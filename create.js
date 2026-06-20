const { pool } = require('./db');
const bcrypt = require('bcrypt');


async function createAdmin() {
  try {
    const email = 'admin@example.com';

    const firstName = 'Admin';
    const lastName = 'User';
    const phone = '1234567890';
    const role = 'admin';
password = await bcrypt.hash('123456', 10);
    const result = await pool.query(
      `INSERT INTO users (email, password_hash, first_name, last_name, phone, role)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [email, password, firstName, lastName, phone, role]
    );

    console.log('Admin created successfully:');
    console.log(result.rows[0]);
  } catch (err) {
    console.error('Error creating admin:', err);
  } finally {
    await pool.end();
  }
}

createAdmin();