const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);

const endpointSecret = process.env.STRIPE_WEBHOOK_SECRET; // TODO: add to .env

// IMPORTANT: this route needs the raw body, not JSON-parsed.
// Mount it BEFORE express.json() middleware in your main server file,
// or use express.raw() specifically for this route.
router.post('/stripe', express.raw({ type: 'application/json' }), async (req, res) => {
    const sig = req.headers['stripe-signature'];

    let event;
    try {
        event = stripe.webhooks.constructEvent(req.body, sig, endpointSecret);
    } catch (err) {
        console.error("Webhook signature verification failed:", err.message);
        return res.status(400).send(`Webhook Error: ${err.message}`);
    }

    const client = await pool.connect();
    try {
        if (event.type === 'payment_intent.succeeded') {
            const paymentIntent = event.data.object;
            const orderId = paymentIntent.metadata.order_id;

            await client.query('BEGIN');

            await client.query(
                `UPDATE payments 
                 SET status = 'paid', paid_at = NOW() 
                 WHERE provider_ref = $1`,
                [paymentIntent.id]
            );

            await client.query(
                `UPDATE orders SET status = 'confirmed' WHERE id = $1`,
                [orderId]
            );

            await client.query('COMMIT');
            console.log(`Order ${orderId} marked as confirmed (paid)`);
        }

        if (event.type === 'payment_intent.payment_failed') {
            const paymentIntent = event.data.object;
            await client.query(
                `UPDATE payments SET status = 'failed' WHERE provider_ref = $1`,
                [paymentIntent.id]
            );
        }

        res.json({ received: true });
    } catch (err) {
        await client.query('ROLLBACK');
        console.error("Webhook handler error:", err);
        res.status(500).json({ error: err.message });
    } finally {
        client.release();
    }
});

module.exports = router;