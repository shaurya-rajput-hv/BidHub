
import bcrypt from "bcryptjs";

// Hash passwords before storing them in the database.
export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

// Verify a login password against its stored bcrypt hash.
export async function verifyPassword(
  password: string,
  passwordHash: string
): Promise<boolean> {
  return bcrypt.compare(password, passwordHash);
}
