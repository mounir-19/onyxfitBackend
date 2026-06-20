const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const { isAdmin } = require('../middlewares/isAdmin');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const Joi = require('joi');

async function getOrCreateSize(client, label, unit, value) {
    const existingSize = await client.query(
        'SELECT id FROM sizes WHERE label = $1',
        [label]
    );

    if (existingSize.rows.length > 0) {
        return existingSize.rows[0].id;
    }
    const newSize = await client.query(
        `INSERT INTO sizes (label, unit, value) 
     VALUES ($1, $2, $3) 
     RETURNING id`,
        [label, unit, value]
    );

    return newSize.rows[0].id;
}

// Add new category
router.post('/categories', isAdmin, async (req, res) => {
    const { name, parent_id, image_url } = req.body;

    if (!name) {
        return res.status(400).json({
            error: 'Category name is required'
        });
    }

    try {

        // Check parent category
        if (parent_id) {
            const parentCheck = await pool.query(
                'SELECT id FROM categories WHERE id = $1',
                [parent_id]
            );

            if (parentCheck.rows.length === 0) {
                return res.status(400).json({
                    error: 'Invalid parent_id'
                });
            }
        }

        const result = await pool.query(
            `INSERT INTO categories (name, parent_id, image_url)
       VALUES ($1, $2, $3)
       RETURNING id, name, parent_id, image_url`,
            [name, parent_id || null, image_url || null]
        );

        res.status(201).json({
            message: 'Category created successfully',
            data: result.rows[0]
        });

    } catch (err) {
        console.error('Create category error:', err);
        res.status(500).json({
            error: 'Server error'
        });
    }
});

// Add new product
router.post('/products', isAdmin, async (req, res) => {
    const { category_id, name, description, brand, image_url, variants } = req.body;

    if (!name || !category_id) {
        return res.status(400).json({
            error: 'Name and category are required'
        });
    }

    const variantsList = variants || [];
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const categoryCheck = await client.query(
            'SELECT id FROM categories WHERE id = $1',
            [category_id]
        );
        if (categoryCheck.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'Invalid category_id' });
        }
        const productResult = await client.query(
            `INSERT INTO products (category_id, name, description, brand, image_url) 
       VALUES ($1, $2, $3, $4, $5) 
       RETURNING *`,
            [category_id, name, description || null, brand || null, image_url || null]
        );
        const productId = productResult.rows[0].id;
        const variantsData = [];
        if (variantsList.length > 0) {
            for (const variant of variantsList) {
                const { sku, flavor, price, stock_qty, unit, value } = variant;
                if (!sku || !price || stock_qty === undefined || !unit || !value) {
                    await client.query('ROLLBACK');
                    return res.status(400).json({
                        error: 'Each variant must have sku, price, stock_qty, unit, and value'
                    });
                }
                const size_label = `${value}${unit}`;
                const size_id = await getOrCreateSize(client, size_label, unit, value);
                const variantResult = await client.query(
                    `INSERT INTO product_variants 
           (product_id, size_id, sku, flavor, price, stock_qty) 
           VALUES ($1, $2, $3, $4, $5, $6) 
           RETURNING *`,
                    [productId, size_id, sku, flavor || null, price, stock_qty]
                );

                variantsData.push(variantResult.rows[0]);
            }
        }

        await client.query('COMMIT');

        res.status(201).json({
            message: 'Product created successfully',
            product: productResult.rows[0],
            variants: variantsData
        });
    } catch (err) {
        await client.query('ROLLBACK');

        if (err.code === '23505') {
            return res.status(400).json({
                error: 'SKU already exists'
            });
        }

        console.error(err);
        res.status(500).json({ error: 'Server error' });
    } finally {
        client.release();
    }
});

// Update product
router.patch('/products/:id', isAdmin, async (req, res) => {
    const { id } = req.params;
    const { category_id, name, description, brand, image_url, is_active } = req.body;

    try {
        if (category_id !== undefined) {
            const categoryCheck = await pool.query(
                'SELECT id FROM categories WHERE id = $1',
                [category_id]
            );
            if (categoryCheck.rows.length === 0) {
                return res.status(400).json({ error: 'Invalid category_id' });
            }
        }

        const updates = [];
        const values = [];
        let paramCount = 1;

        if (category_id !== undefined) {
            updates.push(`category_id = $${paramCount++}`);
            values.push(category_id);
        }
        if (name !== undefined) {
            updates.push(`name = $${paramCount++}`);
            values.push(name);
        }
        if (description !== undefined) {
            updates.push(`description = $${paramCount++}`);
            values.push(description);
        }
        if (brand !== undefined) {
            updates.push(`brand = $${paramCount++}`);
            values.push(brand);
        }
        if (image_url !== undefined) {
            updates.push(`image_url = $${paramCount++}`);
            values.push(image_url);
        }
        if (is_active !== undefined) {
            updates.push(`is_active = $${paramCount++}`);
            values.push(is_active);
        }

        if (updates.length === 0) {
            return res.status(400).json({
                error: 'No fields provided to update'
            });
        }

        values.push(id);
        const result = await pool.query(
            `UPDATE products 
             SET ${updates.join(', ')}
             WHERE id = $${paramCount} 
             RETURNING *`,
            values
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Product not found' });
        }

        res.json({
            message: 'Product updated successfully',
            data: result.rows[0]
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Server error' });
    }
});

// Delete product permanently
router.delete('/products/:id', isAdmin, async (req, res) => {
    const { id } = req.params;

    try {
        const result = await pool.query('DELETE FROM products WHERE id = $1 RETURNING id', [id]);

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Product not found' });
        }

        res.json({ message: 'Product deleted successfully' });
    } catch (err) {
        if (err.code === '23503') {
            // foreign key violation - product has order history
            return res.status(409).json({
                error: 'This product cannot be deleted because it has existing orders. Deactivate it instead.'
            });
        }
        console.error('Delete product error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

// Add variant
router.post('/products/:productId/variants', isAdmin, async (req, res) => {
    const { productId } = req.params;
    const { sku, flavor, price, stock_qty, unit, value } = req.body;

    if (!sku || !price || stock_qty === undefined || !unit || !value) {
        return res.status(400).json({
            error: 'sku, price, stock_qty, unit, and value are required'
        });
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const productCheck = await client.query(
            'SELECT id FROM products WHERE id = $1',
            [productId]
        );
        if (productCheck.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'Invalid product_id' });
        }
        const size_label = `${value}${unit}`;
        const size_id = await getOrCreateSize(client, size_label, unit, value);
        const variantResult = await client.query(
            `INSERT INTO product_variants 
       (product_id, size_id, sku, flavor, price, stock_qty) 
       VALUES ($1, $2, $3, $4, $5, $6) 
       RETURNING *`,
            [productId, size_id, sku, flavor || null, price, stock_qty]
        );

        await client.query('COMMIT');

        res.status(201).json({
            message: 'Variant added successfully',
            variant: variantResult.rows[0]
        });
    } catch (err) {
        await client.query('ROLLBACK');

        if (err.code === '23505') {
            return res.status(400).json({
                error: 'SKU already exists'
            });
        }

        console.error(err);
        res.status(500).json({ error: 'Server error' });
    } finally {
        client.release();
    }
});

// Delete category (forced - children and products get category_id set to NULL automatically)
router.delete('/categories/:id', isAdmin, async (req, res) => {
    const { id } = req.params;

    try {
        const result = await pool.query(
            'DELETE FROM categories WHERE id = $1 RETURNING id, name',
            [id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Category not found' });
        }

        res.json({ message: 'Category deleted successfully', data: result.rows[0] });
    } catch (err) {
        console.error('Delete category error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

// Update variant
router.patch('/variants/:id', isAdmin, async (req, res) => {
    const { id } = req.params;
    const { sku, flavor, price, stock_qty, unit, value, is_active } = req.body;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const updates = [];
        const values = [];
        let paramCount = 1;
        if (unit !== undefined && value !== undefined) {
            const size_label = `${value}${unit}`;
            const size_id = await getOrCreateSize(client, size_label, unit, value);
            updates.push(`size_id = $${paramCount++}`);
            values.push(size_id);
        } else if (unit !== undefined || value !== undefined) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                error: 'Both unit and value must be provided together'
            });
        }

        if (sku !== undefined) {
            updates.push(`sku = $${paramCount++}`);
            values.push(sku);
        }
        if (flavor !== undefined) {
            updates.push(`flavor = $${paramCount++}`);
            values.push(flavor);
        }
        if (price !== undefined) {
            updates.push(`price = $${paramCount++}`);
            values.push(price);
        }
        if (stock_qty !== undefined) {
            updates.push(`stock_qty = $${paramCount++}`);
            values.push(stock_qty);
        }
        if (is_active !== undefined) {
            updates.push(`is_active = $${paramCount++}`);
            values.push(is_active);
        }
        if (updates.length === 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                error: 'No fields provided to update'
            });
        }
        values.push(id);

        const result = await client.query(
            `UPDATE product_variants 
             SET ${updates.join(', ')}
             WHERE id = $${paramCount} 
             RETURNING *`,
            values
        );

        if (result.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Variant not found' });
        }

        await client.query('COMMIT');
        res.json({
            message: 'Variant updated successfully',
            data: result.rows[0]
        });
    } catch (err) {
        await client.query('ROLLBACK');

        if (err.code === '23505') {
            return res.status(400).json({
                error: 'SKU already exists'
            });
        }
        console.error(err);
        res.status(500).json({ error: 'Server error' });
    } finally {
        client.release();
    }
});

// Delete variant (soft delete)
router.delete('/variants/:id', isAdmin, async (req, res) => {
    const { id } = req.params;

    try {
        const result = await pool.query(
            `UPDATE product_variants 
       SET is_active = false 
       WHERE id = $1 
       RETURNING *`,
            [id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Variant not found' });
        }

        res.json({
            message: 'Variant deleted successfully',
            data: result.rows[0]
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Server error' });
    }
});
// get all inactive products 
router.get('/products/inactive', isAdmin, async (req, res) => {
    // Support both pagination styles
    const page = parseInt(req.query.page);
    const limit = Math.max(1, Math.min(parseInt(req.query.limit) || 20, 100));
    const offset = page ? (Math.max(1, page) - 1) * limit : Math.max(parseInt(req.query.offset) || 0, 0);
    const categoryId = parseInt(req.query.category_id);

    try {
        // Build count query
        let countQuery = 'SELECT COUNT(*) FROM products WHERE is_active = FALSE';
        const countValues = [];

        if (!isNaN(categoryId)) {
            countQuery += ' AND category_id = $1';
            countValues.push(categoryId);
        }

        const countResult = await pool.query(countQuery, countValues);
        const totalCount = parseInt(countResult.rows[0].count);
        let query = `
            SELECT 
                p.id,
                p.name,
                p.description,
                p.brand,
                p.image_url,
                p.is_active,
                p.created_at,
                c.id as category_id,
                c.name as category_name
            FROM products p
            LEFT JOIN categories c ON p.category_id = c.id
            WHERE p.is_active = FALSE
        `;
        const values = [];
        let paramIndex = 1;

        if (!isNaN(categoryId)) {
            query += ` AND p.category_id = $${paramIndex++}`;
            values.push(categoryId);
        }

        query += ` ORDER BY p.created_at DESC LIMIT $${paramIndex++} OFFSET $${paramIndex++}`;
        values.push(limit, offset);

        const result = await pool.query(query, values);

        // Return response with flexible pagination info
        const response = {
            message: 'Products retrieved successfully',
            data: result.rows,
            pagination: {
                limit,
                offset,
                total: totalCount,
                hasMore: offset + limit < totalCount
            }
        };

        // Add page info if page was requested
        if (page) {
            response.pagination.page = Math.max(1, page);
            response.pagination.totalPages = Math.ceil(totalCount / limit);
        }

        res.json(response);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Server error' });
    }
});
// Create admin route
router.post('/createAdmin', isAdmin, async (req, res) => {
    const { error } = validateRegister(req.body);
    if (error) {
        return res.status(400).json({ error: error.details[0].message });
    }

    const { email, password, firstName, lastName, phone } = req.body;
    const role = 'admin';
    try {
        const user = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
        if (user.rows.length > 0) {
            return res.status(400).json({ error: 'Email already exists' });
        }
        const hasedPass = await bcrypt.hash(password, 10);
        const newUser = await pool.query("INSERT INTO users (email, password_hash, first_name, last_name, phone, role) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *",
            [email, hasedPass, firstName, lastName, phone, role]);
        const { password_hash: _, ...infos } = newUser.rows[0];
        const token = jwt.sign(
            { id: infos.id, email: infos.email, role: infos.role },
            process.env.JWT_SECRET,
            { expiresIn: '1h' }
        );
        res.status(201).json({ message: 'Admin created successfully', user: { ...infos, token } });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Server error' });
    }
});

// Get all orders - FIXED: Added missing variables
router.get('/orders', isAdmin, async (req, res) => {
    try {
        const limit = parseInt(req.query.limit) || 20;
        const offset = parseInt(req.query.offset) || 0;
        const statusFilter = req.query.status;

        let statusCondition = '';
        const queryParams = [limit, offset];

        if (statusFilter && statusFilter !== 'all') {
            statusCondition = 'WHERE o.status = $3';
            queryParams.push(statusFilter);
        }

        const result = await pool.query(
            `SELECT 
                o.id, 
                o.user_id, 
                o.status,
                o.subtotal, 
                o.shipping_cost, 
                o.total, 
                o.shipping_address, 
                o.created_at,
                json_build_object(
                    'email', u.email,
                    'first_name', u.first_name,
                    'last_name', u.last_name,
                    'phone', u.phone
                ) AS user,
                json_agg(
                    json_build_object(
                        'id', oi.id,
                        'variant_id', oi.variant_id,
                        'product_name', oi.product_name,
                        'variant_sku', oi.variant_sku,
                        'flavor', oi.flavor,
                        'size_label', oi.size_label,
                        'quantity', oi.quantity,
                        'unit_price', oi.unit_price,
                        'item_total', oi.quantity * oi.unit_price
                    ) ORDER BY oi.id
                ) AS items,
                p.status AS payment_status,
                p.provider AS payment_provider,
                p.paid_at
            FROM orders o
            LEFT JOIN users u ON o.user_id = u.id
            LEFT JOIN order_items oi ON o.id = oi.order_id
            LEFT JOIN payments p ON o.id = p.order_id
            ${statusCondition}
            GROUP BY o.id, u.email, u.first_name, u.last_name, u.phone, 
                     p.status, p.provider, p.paid_at
            ORDER BY o.created_at DESC
            LIMIT $1 OFFSET $2`,
            queryParams
        );
        res.json({
            message: 'Orders retrieved successfully',
            data: result.rows
        });
    }
    catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Server error' });
    }
});

// Update order status
router.patch('/orders/:id/status', isAdmin, async (req, res) => {
    const { id } = req.params;
    const { status } = req.body;

    const validStatuses = ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled'];

    if (!validStatuses.includes(status)) {
        return res.status(400).json({
            error: 'Invalid status value',
            valid_statuses: validStatuses
        });
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const orderCheck = await client.query(
            'SELECT status FROM orders WHERE id = $1',
            [id]
        );
        if (orderCheck.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Order not found' });
        }
        const currentStatus = orderCheck.rows[0].status;
        const invalidTransitions = {
            'delivered': ['pending', 'confirmed', 'shipped'],
            'cancelled': ['confirmed', 'shipped', 'delivered'],
        };

        if (invalidTransitions[currentStatus]?.includes(status)) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                error: `Cannot change status from ${currentStatus} to ${status}`
            });
        }
        if (status === 'cancelled' && currentStatus !== 'cancelled') {
            await client.query(
                `UPDATE product_variants pv
                 SET stock_qty = stock_qty + oi.quantity
                 FROM order_items oi
                 WHERE oi.order_id = $1 AND pv.id = oi.variant_id`,
                [id]
            );
        }
        if (currentStatus === 'cancelled' && status !== 'cancelled') {
            const stockCheck = await client.query(
                `SELECT oi.variant_id, oi.quantity, pv.stock_qty, oi.product_name
                 FROM order_items oi
                 JOIN product_variants pv ON oi.variant_id = pv.id
                 WHERE oi.order_id = $1`,
                [id]
            );

            for (const item of stockCheck.rows) {
                if (item.stock_qty < item.quantity) {
                    await client.query('ROLLBACK');
                    return res.status(400).json({
                        error: `Insufficient stock for ${item.product_name}. Available: ${item.stock_qty}, Required: ${item.quantity}`
                    });
                }
            }
            await client.query(
                `UPDATE product_variants pv
                 SET stock_qty = stock_qty - oi.quantity
                 FROM order_items oi
                 WHERE oi.order_id = $1 AND pv.id = oi.variant_id`,
                [id]
            );
        }
        const result = await client.query(
            `UPDATE orders 
             SET status = $1  
             WHERE id = $2
             RETURNING *`,
            [status, id]
        );
        const orderDetails = await client.query(
            `SELECT 
                o.*,
                json_build_object(
                    'email', u.email,
                    'first_name', u.first_name,
                    'last_name', u.last_name
                ) AS user,
                json_agg(json_build_object(
                    'product_name', oi.product_name,
                    'variant_sku', oi.variant_sku,
                    'quantity', oi.quantity,
                    'unit_price', oi.unit_price
                )) AS items
            FROM orders o
            LEFT JOIN users u ON o.user_id = u.id
            LEFT JOIN order_items oi ON o.id = oi.order_id
            WHERE o.id = $1
            GROUP BY o.id, u.email, u.first_name, u.last_name`,
            [id]
        );
        await client.query('COMMIT');
        res.json({
            message: 'Order status updated successfully',
            previous_status: currentStatus,
            new_status: status,
            data: orderDetails.rows[0]
        });
    } catch (err) {
        await client.query('ROLLBACK');
        console.error('Error updating order status:', err);
        res.status(500).json({ error: 'Server error' });
    } finally {
        client.release();
    }
});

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

// Get all admins
router.get('/admins', isAdmin, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT id, email, first_name, last_name, phone, created_at
             FROM users 
             WHERE role = 'admin'
             ORDER BY created_at DESC`
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'No admins found' });
        }
        res.json({
            message: 'Admins retrieved successfully',
            data: result.rows
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Server error' });
    }
});

// Get all users
router.get('/users', isAdmin, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT id, email, first_name, last_name, phone, created_at
             FROM users
             WHERE role = 'customer'
             ORDER BY created_at DESC`
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'No users found' });
        }
        res.json({
            message: 'Users retrieved successfully',
            data: result.rows
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Server error' });
    }
});

//delete admin
router.delete('/admins/:id', isAdmin, async (req, res) => {
    const { id } = req.params;
    try {
        const result = await pool.query(
            `DELETE FROM users 
             WHERE id = $1 AND role = 'admin'
                RETURNING id, email, first_name, last_name, phone, created_at`,
            [id]
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Admin not found or cannot delete non-admin' });
        }
        if (req.user.id === parseInt(id)) {
            return res.status(400).json({ error: "You cannot delete yourself" });
        }
        res.json({
            message: 'Admin deleted successfully',
            data: result.rows[0]
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Server error' });
    }
});
//update admin info
router.patch('/admins/:id', isAdmin, async (req, res) => {
    const { id } = req.params;
    const { email, firstName, lastName, phone } = req.body;
    try {
        const updates = [];
        const values = [];
        let paramCount = 1;
        if (email !== undefined) {
            updates.push(`email = $${paramCount++}`);
            values.push(email);
        }
        if (firstName !== undefined) {
            updates.push(`first_name = $${paramCount++}`);
            values.push(firstName);
        }
        if (lastName !== undefined) {
            updates.push(`last_name = $${paramCount++}`);
            values.push(lastName);
        }
        if (phone !== undefined) {
            updates.push(`phone = $${paramCount++}`);
            values.push(phone);
        }
        if (updates.length === 0) {
            return res.status(400).json({
                error: 'No fields provided to update'
            });
        }
        values.push(id);
        const result = await pool
            .query(
                `UPDATE users 
             SET ${updates.join(', ')}
                WHERE id = $${paramCount} AND role = 'admin'
                RETURNING id, email, first_name, last_name, phone, created_at`,
                values
            );
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Admin not found or cannot update non-admin' });
        }
        res.json({
            message: 'Admin updated successfully',
            data: result.rows[0]
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Server error' });
    }
});
// Get all categories
router.get('/categories', isAdmin, async (req, res) => {
    try {
        const result = await pool.query(`
      SELECT 
        id,
        name,
        parent_id,
        image_url
      FROM categories
      ORDER BY 
        CASE WHEN parent_id IS NULL THEN 0 ELSE 1 END,
        name ASC
    `);

        res.json({
            message: 'Categories retrieved successfully',
            data: result.rows
        });

    } catch (err) {
        console.error('Get categories error:', err);
        res.status(500).json({
            error: 'Server error'
        });
    }
});

module.exports = router;