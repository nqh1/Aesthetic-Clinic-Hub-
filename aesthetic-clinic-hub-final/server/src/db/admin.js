import { ROLES } from '../constants/domain.js';
import { User } from '../models/index.js';
import { hashPassword } from '../utils/password.js';
import { email as emailSchema, password as passwordSchema } from '../validators/schemas.js';

/**
 * Creates a platform administrator — the bootstrap step for a real database,
 * which has no demo accounts (Phase 7, docs: server/README "Adding real clinic
 * data safely"). Never overwrites an existing account; never a demo account.
 */
export async function createAdministrator({ name, email, password }) {
  const problems = [];
  const parsedEmail = emailSchema.safeParse(email ?? '');
  if (!parsedEmail.success) problems.push('a valid --email is required');
  const parsedPassword = passwordSchema.safeParse(password ?? '');
  if (!parsedPassword.success) problems.push(`ADMIN_PASSWORD: ${parsedPassword.error.issues[0].message}`);
  if (!name || name.trim().length < 3) problems.push('a --name of at least 3 characters is required');
  if (problems.length) return { created: false, problems };
  const address = parsedEmail.data.toLowerCase();
  if (await User.exists({ email: address })) return { created: false, problems: [`an account with ${address} already exists — nothing was changed`] };
  const user = await User.create({ name: name.trim(), email: address, role: ROLES.ADMIN, passwordHash: await hashPassword(parsedPassword.data), isDemo: false });
  return { created: true, id: user._id, problems: [] };
}
