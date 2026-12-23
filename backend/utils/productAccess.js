"use strict";
const publicColumns = "id,sku,name,description,category,price,stock_quantity,reorder_level,is_active,created_at,updated_at";
function hasCostAccess(req) {
    return req.profile.role === "admin" || ["inventory.view","reports.view","analytics.view"].some(code=>req.permissions?.has(code));
}
function productColumns(req) {
    return hasCostAccess(req) ? publicColumns + ",cost_price" : publicColumns;
}
function omitCostIfRestricted(req,product) {
    if (!product || hasCostAccess(req)) return product;
    const {cost_price,...safe}=product;
    return safe;
}
module.exports={hasCostAccess,productColumns,omitCostIfRestricted};
