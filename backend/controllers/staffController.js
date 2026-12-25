const { invitationRedirect } = require("../utils/invitation");
const { validateCompensationInput } = require("../utils/compensationValidation");
const { getAdminClient } = require("../config/supabase");

const adminClient = () => getAdminClient();
const managerCanAccessDepartment = (profile, departmentId) =>
    profile.role === "admin" ||
    (profile.role === "manager" && (
        profile.manager_scope === "company" ||
        profile.manager_scope === "department" && !!profile.department_id && profile.department_id === departmentId
    ));

const getStaff = async (req, res) => {
    try {
        const db = adminClient();
        let query = db.from("profiles")
            .select("id,full_name,phone,role,department_id,designation,manager_scope,reports_to,access_enabled,created_at,updated_at")
            .order("created_at", { ascending: false });

        if (req.profile.role === "staff") return res.status(403).json({ message: "Staff accounts cannot browse employee management records" });
        if (req.profile.role === "manager") {
            if (req.profile.manager_scope !== "company" && (req.profile.manager_scope !== "department" || !req.profile.department_id)) return res.status(403).json({message:"Manager scope is not configured"});
            query = query.neq("role", "admin");
            if (req.profile.manager_scope === "department") {
                query = query.eq("department_id", req.profile.department_id);
            }
        }

        const staffRows = [];
        const PAGE_SIZE = 500;
        for (let from = 0; ; from += PAGE_SIZE) {
            const { data: page, error } = await query.range(from, from + PAGE_SIZE - 1);
            if (error) throw error;
            staffRows.push(...(page || []));
            if (!page || page.length < PAGE_SIZE) break;
        }

        const { data: departments, error: departmentError } = await db.from("departments")
            .select("id,name,is_active").order("name");
        if (departmentError) throw departmentError;

        // Auth Admin listUsers is paginated; fetch every page before mapping emails.
        const authUsers = [];
        for (let page = 1; ; page += 1) {
            const { data, error } = await db.auth.admin.listUsers({ page, perPage: 1000 });
            if (error) throw error;
            const batch = data?.users || [];
            authUsers.push(...batch);
            if (batch.length < 1000) break;
        }
        const emailById = new Map(authUsers.map(user => [user.id, user.email || null]));
        const ids = staffRows.map(person => person.id);
        let compensation = [];
        const canViewCompensation = req.profile.role === "admin" ||
            (req.permissions && req.permissions.has("staff.compensation.view"));
        if (ids.length && canViewCompensation) {
            // Managers may view Staff compensation only; Admin may view all
            // non-admin employee compensation.
            const compensationIds = req.profile.role === "admin"
                ? ids
                : staffRows.filter(person => person.role === "staff").map(person => person.id);
            const result = compensationIds.length
                ? await db.from("employee_compensation")
                    .select("id,profile_id,base_salary,currency_code,pay_frequency,effective_from,effective_to")
                    .in("profile_id", compensationIds)
                    .is("effective_to", null)
                : { data: [], error: null };
            if (result.error) throw result.error;
            compensation = result.data || [];
        }

        const departmentMap = new Map((departments || []).map(department => [department.id, department.name]));
        const salaryMap = new Map(compensation.map(item => [item.profile_id, item]));
        return res.json(staffRows.map(person => ({
            ...person,
            email: emailById.get(person.id) || null,
            department_name: departmentMap.get(person.department_id) || null,
            compensation: salaryMap.get(person.id) || null
        })));
    } catch (error) {
        console.error("Staff list error:", error.message);
        return res.status(500).json({ message: "Unable to load staff records" });
    }
};

const inviteEmployee = async (req, res) => {
    try {
        if (!["admin", "manager"].includes(req.profile.role)) return res.status(403).json({ message: "Only Admin or an authorized Manager can invite employees" });
        const full_name = String(req.body.full_name || "").trim();
        const email = String(req.body.email || "").trim().toLowerCase();
        const phone = String(req.body.phone || "").trim();
        const role = req.body.role === "manager" ? "manager" : "staff";
        const departmentId = req.body.department_id || null;
        const designation = String(req.body.designation || "").trim();
        const scope = req.body.manager_scope || null;
        const reportsTo = req.body.reports_to || null;

        if (!full_name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return res.status(400).json({ message: "A valid name and email are required" });
        }
        if (req.profile.role === "manager" && role !== "staff") {
            return res.status(403).json({ message: "Only Admin can appoint Managers" });
        }
        if (req.profile.role === "manager" && req.profile.manager_scope === "department" &&
            departmentId !== req.profile.department_id) {
            return res.status(403).json({ message: "You can add staff only to your department" });
        }
        if (role === "staff" && !departmentId) {
            return res.status(400).json({ message: "Select a department for this employee" });
        }

        const db = adminClient();
        let redirectTo;
        try { redirectTo = invitationRedirect(); } catch {
            return res.status(503).json({ message: "Employee invitation URL is not configured. Contact Admin." });
        }
        const { data, error } = await db.auth.admin.inviteUserByEmail(email, {
            redirectTo,
            data: { full_name, phone }
        });
        if (error) throw error;

        // The auth.users trigger creates the base profile synchronously.
        const { data: assigned, error: assignError } = await db.rpc("admin_set_bizinsight_employee", {
            p_actor_id: req.user.id,
            p_employee_id: data.user.id,
            p_role: role,
            p_department_id: departmentId,
            p_designation: designation || null,
            p_manager_scope: role === "manager" ? scope : null,
            p_reports_to: role === "manager" ? reportsTo : (req.profile.role === "manager" ? req.user.id : null)
        });
        if (assignError) {
            // Compensate for the Auth invitation if the database role/scope
            // assignment fails; do not leave an invited account without a
            // valid BizInsight employee profile.
            const { error: cleanupError } = await db.auth.admin.deleteUser(data.user.id);
            if (cleanupError) {
                console.error("Failed to clean up unassigned invited user:", cleanupError.message);
                return res.status(500).json({
                    message: "Employee setup failed and the pending Auth invitation could not be removed. Contact Admin before retrying."
                });
            }
            throw assignError;
        }

        return res.status(201).json({
            message: role === "manager" ? "Manager invitation sent." : "Staff invitation sent.",
            employee: { id: data.user.id, full_name, role: assigned.role, department_id: assigned.department_id }
        });
    } catch (error) {
        console.error("Staff invitation error:", error.message);
        return res.status(400).json({ message: error.message || "Unable to invite employee" });
    }
};

const updateEmployee = async (req, res) => {
    try {
        const db = adminClient();
        const { data: target, error: targetError } = await db.from("profiles")
            .select("id,role,department_id,designation,manager_scope,reports_to")
            .eq("id", req.params.id).maybeSingle();
        if (targetError) throw targetError;
        if (!target) return res.status(404).json({ message: "Employee not found" });
        if (target.role === "admin") return res.status(403).json({ message: "Admin accounts cannot be managed here" });

        const departmentId = req.body.department_id === undefined ? target.department_id : req.body.department_id;
        if (!managerCanAccessDepartment(req.profile, target.department_id) ||
            !managerCanAccessDepartment(req.profile, departmentId)) {
            return res.status(403).json({ message: "You cannot manage employees outside your department" });
        }

        const role = req.body.role || target.role;
        if (req.profile.role === "manager" && (target.role !== "staff" || role !== "staff")) {
            return res.status(403).json({ message: "Only Admin can appoint or change Managers" });
        }

        const { data, error } = await db.rpc("set_bizinsight_employee_with_alert", {
            p_actor_id: req.user.id,
            p_employee_id: req.params.id,
            p_role: role,
            p_department_id: departmentId,
            p_designation: req.body.designation === undefined ? (target.designation || null) : String(req.body.designation).trim(),
            p_manager_scope: role === "manager" ? (req.body.manager_scope || target.manager_scope) : null,
            p_reports_to: role === "manager" ? (req.body.reports_to || target.reports_to || null) : (req.profile.role === "manager" ? req.user.id : null)
        });
        if (error) throw error;
        return res.json({ message: "Staff record updated.", employee: data });
    } catch (error) {
        console.error("Staff update error:", error.message);
        return res.status(400).json({ message: error.message || "Unable to update employee" });
    }
};

const getDepartments = async (req, res) => {
    try {
        if (req.profile.role === "staff") return res.status(403).json({ message: "Department management is not available to Staff accounts" });
        let query = adminClient().from("departments")
            .select("id,name,description,is_active,created_at").order("name");
        if (req.profile.role === "manager" && req.profile.manager_scope === "department") {
            query = query.eq("id", req.profile.department_id);
        }
        const { data, error } = await query;
        if (error) throw error;
        return res.json((data || []).filter(dept => dept.is_active || req.profile.role === "admin"));
    } catch (error) {
        return res.status(500).json({ message: "Unable to load departments" });
    }
};

const createDepartment = async (req, res) => {
    try {
        if (!["admin", "manager"].includes(req.profile.role)) return res.status(403).json({ message: "Only Admin or an authorized company Manager can create departments" });
        if (req.profile.role === "manager" && req.profile.manager_scope !== "company") {
            return res.status(403).json({ message: "Only Admin or the Overall Manager can create departments" });
        }
        const name = String(req.body.name || "").trim();
        if (name.length < 2 || name.length > 80) {
            return res.status(400).json({ message: "Department name must be 2–80 characters" });
        }
        const { data, error } = await adminClient().from("departments")
            .insert({ name, description: String(req.body.description || "").trim() || null, created_by: req.user.id })
            .select("id,name,description,is_active,created_at").single();
        if (error) throw error;
        return res.status(201).json({ message: "Department created.", department: data });
    } catch (error) {
        return res.status(400).json({ message: error.message || "Unable to create department" });
    }
};

const updateDepartment = async (req, res) => {
    try {
        const db = adminClient();
        const { data: current, error: currentError } = await db.from("departments")
            .select("id").eq("id", req.params.id).maybeSingle();
        if (currentError) throw currentError;
        if (!current) return res.status(404).json({ message: "Department not found" });
        if (!managerCanAccessDepartment(req.profile, req.params.id)) {
            return res.status(403).json({ message: "You cannot modify this department" });
        }
        const updates = {};
        if (req.body.name !== undefined) updates.name = String(req.body.name).trim();
        if (req.body.description !== undefined) updates.description = String(req.body.description).trim() || null;
        if (req.body.is_active !== undefined) {
            if (req.profile.role !== "admin") return res.status(403).json({ message: "Only Admin can deactivate departments" });
            if (req.body.is_active === false) {
                const { count, error } = await db.from("profiles").select("id", { count: "exact", head: true })
                    .eq("department_id", req.params.id);
                if (error) throw error;
                if (count) return res.status(409).json({ message: "Reassign employees before deactivating this department" });
            }
            updates.is_active = Boolean(req.body.is_active);
        }
        const { data, error } = await db.from("departments").update(updates)
            .eq("id", req.params.id).select("id,name,description,is_active").single();
        if (error) throw error;
        return res.json({ message: "Department updated.", department: data });
    } catch (error) {
        return res.status(400).json({ message: error.message || "Unable to update department" });
    }
};

const getPreferences = async (req, res) => {
    try {
        const { data, error } = await adminClient().from("company_preferences").select("*").eq("id", true).single();
        if (error) throw error;
        return res.json(data);
    } catch (error) {
        return res.status(500).json({ message: "Unable to load preferences" });
    }
};

const updatePreferences = async (req, res) => {
    try {
        const { data, error } = await adminClient().rpc("update_bizinsight_preferences", {
            p_actor_id: req.user.id,
            p_management_mode: req.profile.role === "admin" ? (req.body.management_mode || null) : null,
            p_frequent_customer_min_orders: req.body.frequent_customer_min_orders ?? null,
            p_high_value_customer_amount: req.body.high_value_customer_amount ?? null
        });
        if (error) throw error;
        return res.json({ message: "Preferences updated.", preferences: data });
    } catch (error) {
        return res.status(400).json({ message: error.message || "Unable to update preferences" });
    }
};

const updateCompensation = async (req, res) => {
    try {
        const validated = validateCompensationInput(req.body);
        if (!validated.valid) {
            return res.status(400).json({ message: validated.message });
        }
        const { data, error } = await adminClient().rpc("set_bizinsight_employee_compensation", {
            p_actor_id: req.user.id,
            p_employee_id: req.params.id,
            p_base_salary: validated.salary,
            p_currency_code: validated.currencyCode,
            p_pay_frequency: validated.payFrequency,
            p_effective_from: validated.effectiveFrom,
            p_notes: req.body.notes || null
        });
        if (error) throw error;
        return res.json({ message: "Compensation updated.", compensation: data });
    } catch (error) {
        return res.status(400).json({ message: error.message || "Unable to update compensation" });
    }
};

module.exports = {
    getStaff, inviteEmployee, updateEmployee,
    getDepartments, createDepartment, updateDepartment,
    getPreferences, updatePreferences, updateCompensation
};
