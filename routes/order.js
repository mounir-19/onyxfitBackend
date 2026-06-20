const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const { isAdmin } = require('../middlewares/isAdmin');
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);


// ==========================
// Create Order (Client-side)
// ==========================
router.post('/create', async (req, res) => {
    const { user_id, items, shipping_address, shipping_cost = 0, contact_name, contact_phone, contact_email } = req.body;

    if (!items || items.length === 0) {
        return res.status(400).json({ error: "Order must contain items" });
    }

    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        let subtotal = 0;
        const enrichedItems = [];

        for (const item of items) {

            const result = await client.query(
                `SELECT pv.id, pv.sku, pv.price,
                        p.name AS product_name,
                        pv.flavor,
                        s.label AS size_label
                 FROM product_variants pv
                 JOIN products p ON pv.product_id = p.id
                 LEFT JOIN sizes s ON pv.size_id = s.id
                 WHERE pv.id = $1`,
                [item.variant_id]
            );

            if (result.rows.length === 0) {
                throw new Error(`Variant not found: ${item.variant_id}`);
            }

            const variant = result.rows[0];

            const itemTotal = variant.price * item.quantity;
            subtotal += itemTotal;

            enrichedItems.push({
                variant_id: variant.id,
                product_name: variant.product_name,
                variant_sku: variant.sku,
                flavor: variant.flavor,
                size_label: variant.size_label,
                quantity: item.quantity,
                unit_price: variant.price
            });
        }

        const total = subtotal + shipping_cost;

        const orderResult = await client.query(
            `INSERT INTO orders
            (user_id, status, subtotal, shipping_cost, total, shipping_address, contact_name, contact_phone, contact_email, created_at)
            VALUES ($1,'pending',$2,$3,$4,$5,$6,$7,$8,NOW())
            RETURNING id, user_id, status, subtotal, shipping_cost, total, shipping_address, contact_name, contact_phone, contact_email, created_at`,
            [user_id || null, subtotal, shipping_cost, total, shipping_address, contact_name, contact_phone, contact_email]
        );

        const orderId = orderResult.rows[0].id;

        for (const item of enrichedItems) {

            await client.query(
                `INSERT INTO order_items
                (order_id, variant_id, product_name, variant_sku, flavor, size_label, quantity, unit_price)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
                [
                    orderId,
                    item.variant_id,
                    item.product_name,
                    item.variant_sku,
                    item.flavor,
                    item.size_label,
                    item.quantity,
                    item.unit_price
                ]
            );

        }

        await client.query('COMMIT');

        res.status(201).json({
            message: "Order created successfully",
            order_id: orderId,
            subtotal,
            total
        });

    } catch (err) {

        await client.query('ROLLBACK');

        console.error("Order creation error:", err);

        res.status(500).json({ error: err.message });

    } finally {

        client.release();

    }

});

// ==========================
// Create Stripe Payment Intent for an order
// ==========================
router.post('/:orderId/create-payment-intent', async (req, res) => {
    const { orderId } = req.params;

    const client = await pool.connect();
    try {
        const orderResult = await client.query(
            `SELECT id, total, status FROM orders WHERE id = $1`,
            [orderId]
        );

        if (orderResult.rows.length === 0) {
            return res.status(404).json({ error: "Order not found" });
        }

        const order = orderResult.rows[0];

        if (order.status !== 'pending') {
            return res.status(400).json({ error: "Order is not pending payment" });
        }

        // Stripe expects amount in the smallest currency unit (cents)
        const amountInCents = Math.round(Number(order.total) * 100);

        const paymentIntent = await stripe.paymentIntents.create({
            amount: amountInCents,
            currency: 'eur', // TODO: adjust currency if needed
            metadata: { order_id: order.id }
        });

        // Upsert into payments table
        await client.query(
            `INSERT INTO payments (order_id, provider, provider_ref, status, amount)
             VALUES ($1, 'stripe', $2, 'pending', $3)
             ON CONFLICT (order_id)
             DO UPDATE SET provider_ref = $2, status = 'pending', amount = $3`,
            [order.id, paymentIntent.id, order.total]
        );

        res.json({
            client_secret: paymentIntent.client_secret
        });

    } catch (err) {
        console.error("Create payment intent error:", err);
        res.status(500).json({ error: err.message });
    } finally {
        client.release();
    }
});


router.get('/dashboard', isAdmin, async (req, res) => {

    const client = await pool.connect();

    try {

        const ordersResult = await client.query(`
            SELECT
                o.id,
                o.total,
                o.status,
                o.created_at,
                COALESCE(u.first_name, o.contact_name) AS first_name,
                u.last_name,
                COALESCE(u.email, o.contact_email) AS email
            FROM orders o
            LEFT JOIN users u ON o.user_id = u.id
            ORDER BY o.created_at DESC
            LIMIT 50
        `);

        const orders = ordersResult.rows.map(order => ({
            ...order,
            total: Number(order.total)
        }));


        const statusCountsResult = await client.query(`
            SELECT status, COUNT(*) AS count
            FROM orders
            GROUP BY status
        `);

        const statusCounts = {};

        statusCountsResult.rows.forEach(row => {
            statusCounts[row.status] = Number(row.count);
        });


        const totalsResult = await client.query(`
            SELECT
                COUNT(*) AS total_orders,
                COALESCE(SUM(total),0) AS total_sales
            FROM orders
        `);

        const totals = totalsResult.rows[0];

        res.json({
            orders,
            statusCounts,
            totalOrders: Number(totals.total_orders),
            totalSales: Number(totals.total_sales)
        });

    } catch (err) {

        console.error("Dashboard error:", err);

        res.status(500).json({ error: err.message });

    } finally {

        client.release();

    }

});

// Recent orders (for dashboard)
router.get('/recent', isAdmin, async (req, res) => {
    const client = await pool.connect();
    try {
        const ordersResult = await client.query(`
            SELECT
                o.id,
                o.total,
                o.status,
                o.created_at,
                COALESCE(u.first_name, o.contact_name) AS first_name,
                u.last_name,
                COALESCE(u.email, o.contact_email) AS email
            FROM orders o
            LEFT JOIN users u ON o.user_id = u.id
            ORDER BY o.created_at DESC
            LIMIT 10
        `);

        const orders = ordersResult.rows.map(order => ({
            ...order,
            total: Number(order.total)
        }));

        res.json({ data: orders });
    } catch (err) {
        console.error("Recent orders error:", err);
        res.status(500).json({ error: err.message });
    } finally {
        client.release();
    }
});

// Sales analytics (combine dashboard stats)
router.get('/sales', isAdmin, async (req, res) => {
    const client = await pool.connect();
    try {
        const statusCountsResult = await client.query(`
            SELECT status, COUNT(*) AS count
            FROM orders
            GROUP BY status
        `);

        const totalsResult = await client.query(`
            SELECT
                COUNT(*) AS total_orders,
                COALESCE(SUM(total),0) AS total_sales
            FROM orders
        `);

        const statusCounts = {};
        statusCountsResult.rows.forEach(row => {
            statusCounts[row.status] = Number(row.count);
        });

        const totals = totalsResult.rows[0];

        res.json({
            statusCounts,
            totalOrders: Number(totals.total_orders),
            totalSales: Number(totals.total_sales)
        });
    } catch (err) {
        console.error("Sales analytics error:", err);
        res.status(500).json({ error: err.message });
    } finally {
        client.release();
    }
});

// Get all orders (Admin)
router.get('/', isAdmin, async (req, res) => {

    const client = await pool.connect();

    try {

        const ordersResult = await client.query(`
            SELECT
                o.*,
                COALESCE(u.email, o.contact_email) AS user_email,
                COALESCE(u.phone, o.contact_phone) AS user_phone,
                COALESCE(u.first_name || ' ' || u.last_name, o.contact_name) AS user_name
            FROM orders o
            LEFT JOIN users u ON o.user_id = u.id
            ORDER BY o.created_at DESC
        `);

        const orders = [];

        for (const order of ordersResult.rows) {

            const itemsResult = await client.query(
                `SELECT
                    variant_id,
                    product_name,
                    variant_sku,
                    flavor,
                    size_label,
                    quantity,
                    unit_price
                FROM order_items
                WHERE order_id = $1`,
                [order.id]
            );

            orders.push({
                ...order,
                subtotal: Number(order.subtotal).toFixed(2),
                shipping_cost: Number(order.shipping_cost).toFixed(2),
                total: Number(order.total).toFixed(2),
                items: itemsResult.rows.map(item => ({
                    ...item,
                    unit_price: Number(item.unit_price).toFixed(2),
                    item_total: (Number(item.unit_price) * item.quantity).toFixed(2)
                }))
            });

        }

        res.json({ data: orders });

    } catch (err) {

        console.error(err);

        res.status(500).json({ error: err.message });

    } finally {

        client.release();

    }

});


// ==========================
// Get single order
// ==========================
router.get('/:orderId', async (req, res) => {

    const { orderId } = req.params;

    const client = await pool.connect();

    try {

        const orderResult = await client.query(`
            SELECT
                o.id,
                o.user_id,
                o.status,
                o.subtotal,
                o.shipping_cost,
                o.total,
                o.shipping_address,
                o.created_at,
                COALESCE(u.first_name || ' ' || u.last_name, o.contact_name) AS user_name,
                COALESCE(u.email, o.contact_email) AS user_email,
                COALESCE(u.phone, o.contact_phone) AS user_phone
            FROM orders o
            LEFT JOIN users u ON o.user_id = u.id
            WHERE o.id = $1
        `, [orderId]);

        if (orderResult.rows.length === 0) {
            return res.status(404).json({ error: "Order not found" });
        }

        const order = orderResult.rows[0];

        const itemsResult = await client.query(`
            SELECT
                variant_id,
                product_name,
                variant_sku,
                flavor,
                size_label,
                quantity,
                unit_price
            FROM order_items
            WHERE order_id = $1
        `, [orderId]);


        const enrichedOrder = {
            ...order,
            subtotal: Number(order.subtotal).toFixed(2),
            shipping_cost: Number(order.shipping_cost).toFixed(2),
            total: Number(order.total).toFixed(2),
            items: itemsResult.rows.map(item => ({
                ...item,
                unit_price: Number(item.unit_price).toFixed(2),
                item_total: (Number(item.unit_price) * item.quantity).toFixed(2)
            }))
        };

        res.json(enrichedOrder);

    } catch (err) {

        console.error(err);

        res.status(500).json({ error: err.message });

    } finally {

        client.release();

    }

});


// ==========================
// Update order status (Admin)
// ==========================
router.patch('/:orderId/status', isAdmin, async (req, res) => {

    const { orderId } = req.params;
    const { status } = req.body;

    const allowedStatuses = [
        "pending",
        "confirmed",
        "shipped",
        "delivered",
        "cancelled"
    ];

    if (!allowedStatuses.includes(status)) {
        return res.status(400).json({ error: "Invalid order status" });
    }

    const client = await pool.connect();

    try {

        const result = await client.query(
            `UPDATE orders SET status = $1 WHERE id = $2 RETURNING *`,
            [status, orderId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: "Order not found" });
        }

        res.json({
            message: "Status updated",
            order: result.rows[0]
        });

    } catch (err) {

        console.error(err);

        res.status(500).json({ error: err.message });

    } finally {

        client.release();

    }

});
// Get orders for a specific user
router.get('/user/:userId', async (req, res) => {
    const { userId } = req.params;

    const client = await pool.connect();
    try {
        const ordersResult = await client.query(`
            SELECT
                o.id,
                o.status,
                o.subtotal,
                o.shipping_cost,
                o.total,
                o.shipping_address,
                o.created_at
            FROM orders o
            WHERE o.user_id = $1
            ORDER BY o.created_at DESC
        `, [userId]);

        const orders = [];

        for (const order of ordersResult.rows) {
            const itemsResult = await client.query(`
                SELECT
                    variant_id,
                    product_name,
                    variant_sku,
                    flavor,
                    size_label,
                    quantity,
                    unit_price
                FROM order_items
                WHERE order_id = $1
            `, [order.id]);

            orders.push({
                ...order,
                subtotal: Number(order.subtotal).toFixed(2),
                shipping_cost: Number(order.shipping_cost).toFixed(2),
                total: Number(order.total).toFixed(2),
                items: itemsResult.rows.map(item => ({
                    ...item,
                    unit_price: Number(item.unit_price).toFixed(2),
                    item_total: (Number(item.unit_price) * item.quantity).toFixed(2)
                }))
            });
        }

        res.json({ data: orders });
    } catch (err) {
        console.error('Get user orders error:', err);
        res.status(500).json({ error: err.message });
    } finally {
        client.release();
    }
});


module.exports = router;