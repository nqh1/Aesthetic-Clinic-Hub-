import { logger } from '../utils/logger.js';

/**
 * Outbound messages to people (password-reset links). One place to plug in a
 * real provider later (SMTP or an e-mail API); until then:
 *   - "log" (development and tests only — refused in production by config):
 *     the link is written to the server log so the flow can be exercised;
 *   - "disabled": nothing can be delivered, and callers must say so instead
 *     of reporting a message as sent.
 */
export const canDeliver = (config) => config.passwordReset.delivery !== 'disabled';

export async function deliverPasswordReset(config, { user, link, expiresAt }) {
  if (config.passwordReset.delivery === 'log') {
    logger.info('password reset link (development delivery — no e-mail is sent)', { userId: user._id, link, expiresAt: expiresAt.toISOString() });
    return { channel: 'log' };
  }
  throw new Error('No delivery channel is configured for password-reset links.');
}
