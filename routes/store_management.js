const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const { isloggedIn } = require('../middlewares/isLoggedIn');

// get all categories
router.get('/categories', async (req, res) => {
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

// Get all sizes
router.get('/sizes', async (req, res) => {
    try {
        const result = await pool.query(
            'SELECT * FROM sizes ORDER BY unit, value'
        );
        res.json({
            message: 'Sizes retrieved successfully',
            data: result.rows
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Server error' });
    }
});

// IMPORTANT: GET /products/:id MUST come BEFORE GET /products
// Get single product by ID
router.get('/products/:id', async (req, res) => {
    const { id } = req.params;
    console.log("=== GET PRODUCT BY ID ===");
    console.log("Product ID:", id);
    console.log("Request from:", req.ip);

    try {
        const result = await pool.query(
            `SELECT 
         p.id,
         p.name,
         p.description,
         p.brand,
         p.image_url,
         p.is_active,
         p.created_at,
         c.id as category_id,
         c.name as category_name,
         json_agg(
           json_build_object(
             'id', pv.id,
             'sku', pv.sku,
             'flavor', pv.flavor,
             'price', pv.price,
             'stock_qty', pv.stock_qty,
             'is_active', pv.is_active,
             'size', json_build_object(
               'id', s.id,
               'label', s.label,
               'unit', s.unit,
               'value', s.value
             )
           ) ORDER BY s.value
         ) FILTER (WHERE pv.id IS NOT NULL) as variants
       FROM products p
       LEFT JOIN categories c ON p.category_id = c.id
       LEFT JOIN product_variants pv ON p.id = pv.product_id
       LEFT JOIN sizes s ON pv.size_id = s.id
       WHERE p.id = $1
       GROUP BY p.id, c.id, c.name`,
            [id]
        );

        console.log("Query result rows:", result.rows.length);

        if (result.rows.length === 0) {
            console.log("Product not found with ID:", id);
            return res.status(404).json({ error: 'Product not found' });
        }

        console.log("Product found:", result.rows[0].name);
        console.log("Variants count:", result.rows[0].variants ? result.rows[0].variants.length : 0);

        res.json({
            message: 'Product retrieved successfully',
            data: result.rows[0]
        });
    } catch (err) {
        console.error("=== ERROR IN GET PRODUCT ===");
        console.error(err);
        res.status(500).json({ error: 'Server error' });
    }
});

// Get all products with category filtering, pagination, and variants
router.get('/products', async (req, res) => {
    console.log("=== GET ALL PRODUCTS ===");
    console.log("Query params:", req.query);

    // Support both pagination styles
    const page = parseInt(req.query.page);
    const limit = Math.max(1, Math.min(parseInt(req.query.limit) || 20, 100));
    const offset = page ? (Math.max(1, page) - 1) * limit : Math.max(parseInt(req.query.offset) || 0, 0);
    const categoryId = parseInt(req.query.category_id);

    try {
        // Build count query
        let countQuery = 'SELECT COUNT(*) FROM products WHERE is_active = TRUE';
        const countValues = [];

        if (!isNaN(categoryId)) {
            countQuery += ' AND category_id = $1';
            countValues.push(categoryId);
        }

        const countResult = await pool.query(countQuery, countValues);
        const totalCount = parseInt(countResult.rows[0].count);
        console.log("Total products:", totalCount);

        // Build main query - NOW INCLUDING VARIANTS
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
                c.name as category_name,
                json_agg(
                    json_build_object(
                        'id', pv.id,
                        'sku', pv.sku,
                        'flavor', pv.flavor,
                        'price', pv.price,
                        'stock_qty', pv.stock_qty,
                        'is_active', pv.is_active,
                        'size', json_build_object(
                            'id', s.id,
                            'label', s.label,
                            'unit', s.unit,
                            'value', s.value
                        )
                    ) ORDER BY s.value
                ) FILTER (WHERE pv.id IS NOT NULL) as variants
            FROM products p
            LEFT JOIN categories c ON p.category_id = c.id
            LEFT JOIN product_variants pv ON p.id = pv.product_id AND pv.is_active = TRUE
            LEFT JOIN sizes s ON pv.size_id = s.id
            WHERE p.is_active = TRUE
        `;
        const values = [];
        let paramIndex = 1;

        if (!isNaN(categoryId)) {
            query += ` AND p.category_id = $${paramIndex++}`;
            values.push(categoryId);
        }

        query += ` GROUP BY p.id, c.id, c.name ORDER BY p.created_at DESC LIMIT $${paramIndex++} OFFSET $${paramIndex++}`;
        values.push(limit, offset);

        const result = await pool.query(query, values);
        console.log("Products returned:", result.rows.length);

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
        console.error("=== ERROR IN GET PRODUCTS ===");
        console.error(err);
        res.status(500).json({ error: 'Server error' });
    }
});

// get all variants of a product
router.get('/products/:id/variants', async (req, res) => {
    const { id } = req.params;
    console.log("=== GET PRODUCT VARIANTS ===");
    console.log("Product ID:", id);

    try {
        const result = await pool.query(
            `SELECT 
         pv.id,
            pv.sku,
            pv.flavor,
            pv.price,
            pv.stock_qty,
            pv.is_active,
            s.id as size_id,
            s.label as size_label,
            s.unit as size_unit,
            s.value as size_value
       FROM product_variants pv
         LEFT JOIN sizes s ON pv.size_id = s.id
         WHERE pv.product_id = $1
         ORDER BY s.value`,
            [id]
        );

        console.log("Variants found:", result.rows.length);

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Product variants not found' });
        }

        res.json({
            message: 'Product variants retrieved successfully',
            data: result.rows
        });
    } catch (err) {
        console.error("=== ERROR IN GET VARIANTS ===");
        console.error(err);
        res.status(500).json({ error: 'Server error' });
    }
});
// Get reviews for a product
router.get('/products/:id/reviews', async (req, res) => {
    const { id } = req.params;
    try {
        const result = await pool.query(
            `SELECT 
                r.id,
                r.rating,
                r.body,
                r.created_at,
                u.first_name,
                u.last_name
             FROM reviews r
             JOIN users u ON r.user_id = u.id
             WHERE r.product_id = $1
             ORDER BY r.created_at DESC`,
            [id]
        );

        const summary = await pool.query(
            `SELECT 
                COUNT(*) as total,
                COALESCE(AVG(rating), 0) as average,
                COUNT(*) FILTER (WHERE rating = 5) as star5,
                COUNT(*) FILTER (WHERE rating = 4) as star4,
                COUNT(*) FILTER (WHERE rating = 3) as star3,
                COUNT(*) FILTER (WHERE rating = 2) as star2,
                COUNT(*) FILTER (WHERE rating = 1) as star1
             FROM reviews WHERE product_id = $1`,
            [id]
        );

        const s = summary.rows[0];
        const total = Number(s.total);

        res.json({
            message: 'Reviews retrieved successfully',
            data: result.rows,
            summary: {
                total,
                average: total > 0 ? Number(s.average).toFixed(1) : 0,
                breakdown: {
                    5: total > 0 ? Math.round((s.star5 / total) * 100) : 0,
                    4: total > 0 ? Math.round((s.star4 / total) * 100) : 0,
                    3: total > 0 ? Math.round((s.star3 / total) * 100) : 0,
                    2: total > 0 ? Math.round((s.star2 / total) * 100) : 0,
                    1: total > 0 ? Math.round((s.star1 / total) * 100) : 0,
                }
            }
        });
    } catch (err) {
        console.error('Get reviews error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

// Add/update a review (one per user per product)
router.post('/products/:id/reviews', async (req, res) => {
    const { id } = req.params;
    const { user_id, rating, body } = req.body;

    if (!user_id || !rating) {
        return res.status(400).json({ error: 'user_id and rating are required' });
    }
    if (rating < 1 || rating > 5) {
        return res.status(400).json({ error: 'Rating must be between 1 and 5' });
    }

    try {
        const result = await pool.query(
            `INSERT INTO reviews (product_id, user_id, rating, body)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (product_id, user_id)
             DO UPDATE SET rating = $3, body = $4, created_at = NOW()
             RETURNING id, rating, body, created_at`,
            [id, user_id, rating, body || null]
        );

        res.status(201).json({
            message: 'Review submitted successfully',
            data: result.rows[0]
        });
    } catch (err) {
        console.error('Add review error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

// Add to cart
router.post('/cart', async (req, res) => {
    const { user_id, variant_id, quantity } = req.body;

    console.log("=== ADD TO CART ===");
    console.log("User ID:", user_id);
    console.log("Variant ID:", variant_id);
    console.log("Quantity:", quantity);

    if (!user_id || !variant_id || !quantity) {
        console.log("Missing required fields");
        return res.status(400).json({ error: 'Missing required fields' });
    }

    try {
        // Get or create cart for user
        let cart = await pool.query(
            `SELECT id FROM carts WHERE user_id = $1`,
            [user_id]
        );

        let cart_id;
        if (cart.rows.length === 0) {
            console.log("Creating new cart for user");
            const newCart = await pool.query(
                `INSERT INTO carts (user_id) VALUES ($1) RETURNING id`,
                [user_id]
            );
            cart_id = newCart.rows[0].id;
        } else {
            cart_id = cart.rows[0].id;
            console.log("Using existing cart:", cart_id);
        }

        // Check if variant exists and is active
        const variantCheck = await pool.query(
            `SELECT pv.id, pv.stock_qty, pv.is_active, p.is_active as product_active
             FROM product_variants pv
             JOIN products p ON pv.product_id = p.id
             WHERE pv.id = $1`,
            [variant_id]
        );

        if (variantCheck.rows.length === 0) {
            console.log("Variant not found");
            return res.status(404).json({ error: 'Product variant not found' });
        }

        if (!variantCheck.rows[0].is_active || !variantCheck.rows[0].product_active) {
            console.log("Product not available");
            return res.status(400).json({ error: 'Product is not available' });
        }

        if (variantCheck.rows[0].stock_qty < quantity) {
            console.log("Insufficient stock");
            return res.status(400).json({
                error: 'Insufficient stock',
                available: variantCheck.rows[0].stock_qty
            });
        }

        // Add or update cart item
        const result = await pool.query(
            `INSERT INTO cart_items (cart_id, variant_id, quantity) 
             VALUES ($1, $2, $3)
             ON CONFLICT (cart_id, variant_id) 
             DO UPDATE SET quantity = cart_items.quantity + $3
             RETURNING id, cart_id, variant_id, quantity`,
            [cart_id, variant_id, quantity]
        );

        console.log("Item added to cart successfully:", result.rows[0]);
        res.status(201).json({
            message: 'Item added to cart successfully',
            data: result.rows[0]
        });
    } catch (err) {
        console.error('=== ERROR ADDING TO CART ===');
        console.error(err);
        res.status(500).json({ error: 'Server error' });
    }
});

// Get cart items for a user - REMOVED isloggedIn middleware temporarily for debugging
router.get('/cart', async (req, res) => {
    const userId = req.query.user_id;

    console.log("=== GET CART ===");
    console.log("User ID from query:", userId);
    console.log("Request headers:", req.headers);

    if (!userId) {
        console.log("No user ID provided");
        return res.status(400).json({ error: 'User ID required' });
    }

    try {
        console.log("Querying cart for user:", userId);
        const result = await pool.query(
            `SELECT 
                ci.id,
                ci.quantity,
                pv.id as variant_id,
                pv.sku,
                pv.flavor,
                pv.price,
                pv.stock_qty,
                pv.is_active as variant_active,
                s.id as size_id,
                s.label as size_label,
                s.unit as size_unit,
                s.value as size_value,
                p.id as product_id,
                p.name as product_name,
                p.brand as product_brand,
                p.image_url as product_image,
                p.is_active as product_active
             FROM carts c
             JOIN cart_items ci ON c.id = ci.cart_id
             JOIN product_variants pv ON ci.variant_id = pv.id
             LEFT JOIN sizes s ON pv.size_id = s.id
             LEFT JOIN products p ON pv.product_id = p.id
             WHERE c.user_id = $1
             ORDER BY ci.id DESC`,
            [userId]
        );

        console.log("Cart items found:", result.rows.length);
        res.json({
            message: 'Cart items retrieved successfully',
            data: result.rows
        });
    } catch (err) {
        console.error('=== ERROR FETCHING CART ===');
        console.error(err);
        res.status(500).json({ error: 'Server error' });
    }
});

// Update cart item quantity
router.patch('/cart/:itemId', async (req, res) => {
    const { itemId } = req.params;
    const { quantity } = req.body;

    console.log("=== UPDATE CART ITEM ===");
    console.log("Item ID:", itemId);
    console.log("New quantity:", quantity);

    if (!quantity || quantity < 0) {
        return res.status(400).json({ error: 'Invalid quantity' });
    }

    try {
        // If quantity is 0, delete the item
        if (quantity === 0) {
            console.log("Quantity is 0, removing item");
            await pool.query('DELETE FROM cart_items WHERE id = $1', [itemId]);
            return res.json({ message: 'Item removed from cart' });
        }

        // Check stock availability
        const stockCheck = await pool.query(
            `SELECT pv.stock_qty, pv.is_active
             FROM cart_items ci
             JOIN product_variants pv ON ci.variant_id = pv.id
             WHERE ci.id = $1`,
            [itemId]
        );

        if (stockCheck.rows.length === 0) {
            console.log("Cart item not found");
            return res.status(404).json({ error: 'Cart item not found' });
        }

        if (!stockCheck.rows[0].is_active) {
            console.log("Product no longer available");
            return res.status(400).json({ error: 'Product is no longer available' });
        }

        if (stockCheck.rows[0].stock_qty < quantity) {
            console.log("Insufficient stock");
            return res.status(400).json({
                error: 'Insufficient stock',
                available: stockCheck.rows[0].stock_qty
            });
        }

        // Update quantity
        const result = await pool.query(
            `UPDATE cart_items 
             SET quantity = $1
             WHERE id = $2
             RETURNING id, variant_id, quantity`,
            [quantity, itemId]
        );

        console.log("Cart item updated successfully");
        res.json({
            message: 'Cart item updated successfully',
            data: result.rows[0]
        });
    } catch (err) {
        console.error('=== ERROR UPDATING CART ITEM ===');
        console.error(err);
        res.status(500).json({ error: 'Server error' });
    }
});
// Remove item from cart
router.delete('/cart/:itemId', async (req, res) => {
    const { itemId } = req.params;

    console.log("=== REMOVE CART ITEM ===");
    console.log("Item ID:", itemId);

    try {
        const result = await pool.query(
            'DELETE FROM cart_items WHERE id = $1 RETURNING id',
            [itemId]
        );

        if (result.rows.length === 0) {
            console.log("Cart item not found");
            return res.status(404).json({ error: 'Cart item not found' });
        }

        console.log("Item removed successfully");
        res.json({
            message: 'Item removed from cart successfully',
            data: { id: result.rows[0].id }
        });
    } catch (err) {
        console.error('=== ERROR REMOVING CART ITEM ===');
        console.error(err);
        res.status(500).json({ error: 'Server error' });
    }
});

// Clear entire cart
router.delete('/cart/clear', async (req, res) => {
    const userId = req.query.user_id;

    console.log("=== CLEAR CART ===");
    console.log("User ID:", userId);

    if (!userId) {
        return res.status(400).json({ error: 'User ID required' });
    }

    try {
        await pool.query(
            `DELETE FROM cart_items 
             WHERE cart_id IN (SELECT id FROM carts WHERE user_id = $1)`,
            [userId]
        );

        console.log("Cart cleared successfully");
        res.json({ message: 'Cart cleared successfully' });
    } catch (err) {
        console.error('=== ERROR CLEARING CART ===');
        console.error(err);
        res.status(500).json({ error: 'Server error' });
    }
});

module.exports = router;