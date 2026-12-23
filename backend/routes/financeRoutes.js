const router = require("express").Router();
const protect = require("../middleware/authMiddleware");
const { requirePermission } = protect;
const finance = require("../controllers/financeController");
router.use(protect);
router.get("/",requirePermission("finance.view"),finance.report);
router.post("/",requirePermission("finance.create"),finance.record);
router.post("/:id/void",requirePermission("finance.void"),finance.voidEntry);
module.exports=router;
