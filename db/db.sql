CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ========================
-- USERS
-- ========================

CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid (),
    email VARCHAR(255) UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    first_name VARCHAR(100),
    last_name VARCHAR(100),
    phone VARCHAR(20),
    role VARCHAR(20) NOT NULL DEFAULT 'customer',
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ========================
-- CATALOG
-- ========================

CREATE TABLE categories (
    id SERIAL PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    parent_id INT REFERENCES categories (id) ON DELETE SET NULL,
    image_url TEXT
);

CREATE TABLE products (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid (),
    category_id INT REFERENCES categories (id) ON DELETE SET NULL,
    name VARCHAR(255) NOT NULL,
    description TEXT,
    brand VARCHAR(100),
    image_url TEXT,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Reusable sizes across all product types
CREATE TABLE sizes (
    id SERIAL PRIMARY KEY,
    label VARCHAR(50) UNIQUE NOT NULL, -- '1kg', '2lbs', '500ml', '30 servings'
    unit VARCHAR(20), -- 'kg', 'lbs', 'ml', 'servings'
    value NUMERIC(8, 2) -- 1, 2, 500, 30 (for sorting/filtering)
);

CREATE TABLE product_variants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid (),
    product_id UUID NOT NULL REFERENCES products (id) ON DELETE CASCADE,
    size_id INT REFERENCES sizes (id) ON DELETE SET NULL,
    sku VARCHAR(100) UNIQUE NOT NULL,
    flavor VARCHAR(100),
    price NUMERIC(10, 2) NOT NULL,
    stock_qty INT NOT NULL DEFAULT 0,
    is_active BOOLEAN DEFAULT TRUE
);

CREATE TABLE product_images (
    id SERIAL PRIMARY KEY,
    product_id UUID NOT NULL REFERENCES products (id) ON DELETE CASCADE,
    image_url TEXT NOT NULL,
    is_main BOOLEAN DEFAULT FALSE
);
-- ========================
-- CART
-- ========================

CREATE TABLE carts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid (),
    user_id UUID REFERENCES users (id) ON DELETE CASCADE,
    session_id VARCHAR(255),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE cart_items (
    id SERIAL PRIMARY KEY,
    cart_id UUID NOT NULL REFERENCES carts (id) ON DELETE CASCADE,
    variant_id UUID NOT NULL REFERENCES product_variants (id) ON DELETE CASCADE,
    quantity INT NOT NULL DEFAULT 1 CHECK (quantity > 0),
    UNIQUE (cart_id, variant_id)
);

-- ========================
-- ORDERS
-- ========================

CREATE TABLE orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid (),
    user_id UUID REFERENCES users (id) ON DELETE SET NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending',
    -- pending | confirmed | shipped | delivered | cancelled
    subtotal NUMERIC(10, 2) NOT NULL,
    shipping_cost NUMERIC(10, 2) DEFAULT 0,
    total NUMERIC(10, 2) NOT NULL,
    shipping_address TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE order_items (
    id SERIAL PRIMARY KEY,
    order_id UUID NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    variant_id UUID NOT NULL REFERENCES product_variants (id),
    product_name VARCHAR(255) NOT NULL, -- snapshot
    variant_sku VARCHAR(100) NOT NULL, -- snapshot
    flavor VARCHAR(100), -- snapshot
    size_label VARCHAR(50), -- snapshot
    quantity INT NOT NULL,
    unit_price NUMERIC(10, 2) NOT NULL
);

-- ========================
-- PAYMENTS
-- ========================

CREATE TABLE payments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid (),
    order_id UUID UNIQUE NOT NULL REFERENCES orders (id),
    provider VARCHAR(50) NOT NULL,
    provider_ref VARCHAR(255),
    status VARCHAR(20) NOT NULL DEFAULT 'pending',
    -- pending | paid | failed | refunded
    amount NUMERIC(10, 2) NOT NULL,
    paid_at TIMESTAMPTZ
);

-- ========================
-- REVIEWS
-- ========================
CREATE TABLE reviews (
    id SERIAL PRIMARY KEY,
    product_id UUID NOT NULL REFERENCES products (id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
    body TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE (product_id, user_id)
);

-- ========================
-- INDEXES
-- ========================

CREATE INDEX idx_products_category ON products (category_id);

CREATE INDEX idx_products_active ON products (is_active);

CREATE INDEX idx_variants_product ON product_variants (product_id);

CREATE INDEX idx_variants_size ON product_variants (size_id);

CREATE INDEX idx_variants_active ON product_variants (is_active);

CREATE INDEX idx_cart_user ON carts (user_id);

CREATE INDEX idx_cart_session ON carts (session_id);

CREATE INDEX idx_cart_items_cart ON cart_items (cart_id);

CREATE INDEX idx_orders_user ON orders (user_id);

CREATE INDEX idx_orders_status ON orders (status);

CREATE INDEX idx_order_items_order ON order_items (order_id);

CREATE INDEX idx_reviews_product ON reviews (product_id);

CREATE INDEX idx_product_variants_product_id ON product_variants (product_id);

CREATE INDEX idx_product_images_product_id ON product_images (product_id);

ALTER TABLE orders ADD COLUMN contact_name VARCHAR(150);

ALTER TABLE orders ADD COLUMN contact_phone VARCHAR(20);

ALTER TABLE orders ADD COLUMN contact_email VARCHAR(255);