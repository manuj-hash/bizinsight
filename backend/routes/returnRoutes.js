const router=require("express").Router();
const protect=require("../middleware/authMiddleware");
const {requirePermission}=protect;
const c=require("../controllers/returnController");
router.use(protect);
router.get("/",requirePermission("returns.view"),c.list);
router.get("/:id",requirePermission("returns.view"),c.detail);
router.post("/:id",requirePermission("returns.record"),c.record);
module.exports=router;
