
import { readPool } from "../../infrastructure/database/db.js";
import { verifyPassword } from "./password.service.js";
import { generateToken } from "./jwt.service.js";

interface LoginInput {
  email: string;
  password: string;
}

// Check the password and generate their JWT.
export async function login(input: LoginInput) {
  const email = input.email.trim().toLowerCase();

  const result = await readPool.query(
    `SELECT id, name, email, role, password_hash
     FROM users
     WHERE email = $1`,
    [email]
  );

  const user = result.rows[0];

  // Use the same response for unknown users and incorrect passwords.
  if (!user) {
    return null;
  }

  const passwordValid = await verifyPassword(
    input.password,
    user.password_hash
  );

  if (!passwordValid) {
    return null;
  }

  const token = generateToken({ userId: user.id, role: user.role });

  // Never expose the password hash in the API response.
  return {
    token,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
    },
  };
}
