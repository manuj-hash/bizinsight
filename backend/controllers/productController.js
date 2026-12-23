const { getAdminClient } = require("../config/supabase");

const getProducts = async (req, res) => {
    try {
        const canViewFullInventory = req.profile.role === "admin" ||
            (req.permissions && (req.permissions.has("inventory.view") || req.permissions.has("reports.view")));
        const columns = canViewFullInventory ? "*" : "id,sku,name,description,category,price,stock_quantity,reorder_level,is_active,created_at";
        const { data, error } = await req.supabase
            .from("products")
            .select(columns)
            .order("created_at", { ascending: false });
        if (error) throw error;
        return res.status(200).json(data || []);
    } catch (error) {
        console.error("Get products:", error.message);
        return res.status(500).json({ message: "Unable to load products" });
    }
};

const getProduct = async (req, res) => {
    try {
        const canViewFullInventory = req.profile.role === "admin" ||
            (req.permissions && (req.permissions.has("inventory.view") || req.permissions.has("reports.view")));
        const columns = canViewFullInventory ? "*" : "id,sku,name,description,category,price,stock_quantity,reorder_level,is_active,created_at";
        const { data, error } = await req.supabase
            .from("products")
            .select(columns)
            .eq("id", req.params.id)
            .maybeSingle();
        if (error) throw error;
        if (!data) return res.status(404).json({ message: "Product not found" });
        return res.status(200).json(data);
    } catch (error) {
        return res.status(500).json({ message: "Unable to load product" });
    }
};

const addProduct = async (req, res) => {
    try {
        const {
            sku, name, description, category, price,
            cost_price, stock_quantity = 0, reorder_level = 0
        } = req.body;

        const initialStock = Number(stock_quantity);
        const sellingPrice = Number(price);
        const costPrice = Number(cost_price || 0);
        const reorderLevel = Number(reorder_level || 0);

        if (typeof sku !== "string" || !sku.trim() ||
            typeof name !== "string" || !name.trim() ||
            price === undefined) {
            return res.status(400).json({
                message: "SKU, product name and selling price are required"
            });
        }

        if (![sellingPrice, costPrice, initialStock, reorderLevel].every(Number.isFinite) ||
            sellingPrice < 0 || costPrice < 0 || initialStock < 0 || reorderLevel < 0 ||
            !Number.isInteger(initialStock) || !Number.isInteger(reorderLevel)) {
            return res.status(400).json({
                message: "Prices must be non-negative numbers; stock and reorder level must be non-negative integers"
            });
        }

        // Product and opening ledger entry commit together in the database.
        const { data: product, error } = await getAdminClient().rpc("create_bizinsight_product_atomic", {
            p_actor_id: req.user.id, p_sku: sku.trim(), p_name: name.trim(),
            p_description: description || null, p_category: category || null,
            p_price: sellingPrice, p_cost_price: costPrice,
            p_opening_stock: initialStock, p_reorder_level: reorderLevel
        });
        if (error) {
            if (error.code === "PGRST202") return res.status(503).json({ message: "Atomic product migration is not installed. No product was created." });
            throw error;
        }
        return res.status(201).json({ message: "Product added successfully", product });
    } catch (error) {
        console.error("Add product:", error.message);
        return res.status(400).json({ message: error.message || "Unable to add product" });
    }
};

const updateProduct = async (req, res) => {
    try {
        if (req.body.stock_quantity !== undefined) {
            return res.status(400).json({
                message: "Stock cannot be edited in product details. Record a stock movement with a reason."
            });
        }

        const allowedFields = [
            "sku", "name", "description", "category",
            "price", "cost_price", "reorder_level"
        ];
        const updates = {};

        for (const field of allowedFields) {
            if (req.body[field] !== undefined) updates[field] = req.body[field];
        }

        for (const field of ["price", "cost_price", "reorder_level"]) {
            if (updates[field] !== undefined) {
                const value = Number(updates[field]);
                if (!Number.isFinite(value) || value < 0 ||
                    (field === "reorder_level" && !Number.isInteger(value))) {
                    return res.status(400).json({
                        message: `${field} must be a valid non-negative ${field === "reorder_level" ? "integer" : "number"}`
                    });
                }
                updates[field] = value;
            }
        }

        if (updates.name !== undefined) {
            if (typeof updates.name !== "string" || !updates.name.trim()) {
                return res.status(400).json({ message: "Product name cannot be empty" });
            }
            updates.name = updates.name.trim();
        }
        if (updates.sku !== undefined) {
            if (typeof updates.sku !== "string" || !updates.sku.trim()) {
                return res.status(400).json({ message: "SKU cannot be empty" });
            }
            updates.sku = updates.sku.trim();
        }
        if (Object.keys(updates).length === 0) {
            return res.status(400).json({ message: "No valid product fields provided" });
        }

        const { data, error } = await getAdminClient()
            .from("products")
            .update(updates)
            .eq("id", req.params.id)
            .select()
            .maybeSingle();

        if (error) throw error;
        if (!data) return res.status(404).json({ message: "Product not found" });

        return res.status(200).json({
            message: "Product updated successfully",
            product: data
        });
    } catch (error) {
        return res.status(400).json({ message: error.message || "Unable to update product" });
    }
};

// Archive instead of physically deleting a product referenced by historical orders.
const deleteProduct = async (req, res) => {
    try {
        const db = getAdminClient();
        const { data: archivedId, error } = await db.rpc("archive_bizinsight_product", {
            p_actor_id: req.user.id,
            p_product_id: req.params.id
        });
        if (error) throw error;
        if (!archivedId) return res.status(404).json({ message: "Product not found" });

        const { data: product, error: fetchError } = await db.from("products")
            .select("*").eq("id", archivedId).single();
        if (fetchError) throw fetchError;
        return res.status(200).json({
            message: "Product archived. Historical order records are preserved.",
            product
        });
    } catch (error) {
        return res.status(400).json({ message: error.message || "Unable to archive product" });
    }
};

module.exports = { getProducts, getProduct, addProduct, updateProduct, deleteProduct };
