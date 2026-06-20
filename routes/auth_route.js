const express = require('express');
const router = express.Router();
const jwt = require('jsonwebtoken');
const Joi = require('joi');
const { pool } = require('../db');
const bcrypt = require('bcrypt');

//register route
router.post('/register', async (req, res) => {
    const { error } = validateRegister(req.body);
    if (error) {
        return res.status(400).json({ error: error.details[0].message });
    }

    const { email, password, firstName, lastName, phone } = req.body;
    const role = 'customer';
    try {
        const user = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
        if (user.rows.length > 0) {
            return res.status(400).json({ error: 'Email already exists' });
        }
        const hashedPass = await bcrypt.hash(password, 10);
        const newUser = await pool.query(
            "INSERT INTO users (email, password_hash, first_name, last_name, phone, role) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *",
            [email, hashedPass, firstName, lastName, phone, role]
        );

        // FIXED: Properly exclude password_hash from response
        const { password_hash, ...userInfo } = newUser.rows[0];

        const token = jwt.sign(
            { id: userInfo.id, email: userInfo.email, role: userInfo.role },
            process.env.JWT_SECRET,
            { expiresIn: '1h' }
        );

        res.status(201).json({
            message: 'User registered successfully',
            user: { ...userInfo, token }
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Server error' });
    }
});

//login route
router.post('/login', async (req, res) => {
    const { error } = validateLogin(req.body);
    if (error) {
        return res.status(400).json({ error: error.details[0].message });
    }

    const { email, password } = req.body;
    try {
        const user = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
        if (user.rows.length === 0) {
            return res.status(400).json({ error: 'Invalid email or password' });
        }

        const checkPass = await bcrypt.compare(password, user.rows[0].password_hash);
        if (!checkPass) {
            return res.status(400).json({ error: 'Invalid email or password' });
        }

        // FIXED: Properly exclude password_hash from response
        const { password_hash, ...userInfo } = user.rows[0];

        const token = jwt.sign(
            { id: userInfo.id, email: userInfo.email, role: userInfo.role },
            process.env.JWT_SECRET,
            { expiresIn: '1h' }
        );

        res.status(200).json({
            message: 'Login successful',
            user: { ...userInfo, token }
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Server error' });
    }
});


// Update profile (name, phone)
router.patch('/profile/:userId', async (req, res) => {
    const { userId } = req.params;
    const { error } = validateProfileUpdate(req.body);
    if (error) {
        return res.status(400).json({ error: error.details[0].message });
    }

    const { firstName, lastName, phone } = req.body;

    try {
        const result = await pool.query(
            `UPDATE users 
             SET first_name = $1, last_name = $2, phone = $3
             WHERE id = $4
             RETURNING id, email, first_name, last_name, phone, role, created_at`,
            [firstName, lastName, phone, userId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'User not found' });
        }

        res.json({
            message: 'Profile updated successfully',
            user: result.rows[0]
        });
    } catch (err) {
        console.error('Update profile error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

// Change password
router.patch('/password/:userId', async (req, res) => {
    const { userId } = req.params;
    const { error } = validatePasswordChange(req.body);
    if (error) {
        return res.status(400).json({ error: error.details[0].message });
    }

    const { currentPassword, newPassword } = req.body;

    try {
        const user = await pool.query('SELECT password_hash FROM users WHERE id = $1', [userId]);
        if (user.rows.length === 0) {
            return res.status(404).json({ error: 'User not found' });
        }

        const checkPass = await bcrypt.compare(currentPassword, user.rows[0].password_hash);
        if (!checkPass) {
            return res.status(400).json({ error: 'Current password is incorrect' });
        }

        const hashedPass = await bcrypt.hash(newPassword, 10);

        await pool.query(
            'UPDATE users SET password_hash = $1 WHERE id = $2',
            [hashedPass, userId]
        );

        res.json({ message: 'Password updated successfully' });
    } catch (err) {
        console.error('Change password error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});
//register validator
function validateRegister(data) {
    const schema = Joi.object({
        email: Joi.string().email().required(),
        password: Joi.string().trim().min(6).max(30).required(),
        firstName: Joi.string().trim().min(2).max(30).required(),
        lastName: Joi.string().trim().min(2).max(30).required(),
        phone: Joi.string().trim().min(10).max(15).required(),
    });
    return schema.validate(data);
}

//login validator
function validateLogin(data) {
    const schema = Joi.object({
        email: Joi.string().email().required(),
        password: Joi.string().trim().min(6).max(30).required(),
    });
    return schema.validate(data);
}

//profile update validator
function validateProfileUpdate(data) {
    const schema = Joi.object({
        firstName: Joi.string().trim().min(2).max(30).required(),
        lastName: Joi.string().trim().min(2).max(30).required(),
        phone: Joi.string().trim().min(10).max(15).required(),
    });
    return schema.validate(data);
}

//password change validator
function validatePasswordChange(data) {
    const schema = Joi.object({
        currentPassword: Joi.string().trim().min(6).max(30).required(),
        newPassword: Joi.string().trim().min(6).max(30).required(),
    });
    return schema.validate(data);
}
module.exports = router;