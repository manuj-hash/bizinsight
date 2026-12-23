const express = require("express");
const router = express.Router();

const {
    register,
    login,
    acceptInvitation,
    getMe,
    logout
} = require("../controllers/authController");

const protect = require("../middleware/authMiddleware");

router.post("/register", register);
router.post("/login", login);
router.post("/accept-invitation", acceptInvitation);
router.get("/me", protect, getMe);
router.post("/logout", protect, logout);

module.exports = router;