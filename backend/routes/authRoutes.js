const express = require("express");
const router = express.Router();

const {
    register,
    login,
    acceptInvitation,
    getMe
} = require("../controllers/authController");

const protect = require("../middleware/authMiddleware");

router.post("/register", register);
router.post("/login", login);
router.post("/accept-invitation", acceptInvitation);
router.get("/me", protect, getMe);

module.exports = router;