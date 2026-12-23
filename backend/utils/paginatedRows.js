"use strict";

// Supabase/PostgREST caps each response. Keep the existing list API shape,
// but retrieve all pages with a deterministic secondary primary-key order.
// Continue until an empty page (the server may use a smaller max_rows).
async function fetchAllRows(buildQuery, orderColumn, ascending = true) {
    const rows = [];
    const seen = new Set();
    const pageSize = 1000;
    for (let offset = 0; ; ) {
        let query = buildQuery().order(orderColumn, { ascending });
        if (orderColumn !== "id") query = query.order("id", { ascending: true });
        const { data, error } = await query.range(offset, offset + pageSize - 1);
        if (error) throw error;
        if (!Array.isArray(data)) throw new Error("Unexpected list response");
        if (!data.length) return rows;
        for (const row of data) {
            if (!row.id || seen.has(row.id)) throw new Error("List changed while loading; retry the request");
            seen.add(row.id);
            rows.push(row);
        }
        offset += data.length;
    }
}

module.exports = { fetchAllRows };
