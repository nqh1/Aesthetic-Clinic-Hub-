import { useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowLeft, Info, Mail, MailCheck } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { Link } from 'react-router';
import { z } from 'zod';
import { AuthCard } from '@/components/auth/AuthCard';
import { Button } from '@/components/common/Button';
import { Field, TextInput } from '@/components/common/Form';
import { FormAlert } from '@/components/common/States';
import { ROUTES } from '@/constants/routes';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { requestPasswordReset } from '@/services/authService';
import { emailField } from '@/utils/validation';

const schema = z.object({ email: emailField });

/**
 * What the confirmation says depends on where the link actually went (the
 * `delivery` the service reports) — never "check your inbox" unless an email
 * provider accepted a message.
 */
const OUTBOX = {
  overline: 'Development server',
  title: 'Reset link created',
  text: (email) => `No email was sent: this development server writes reset links to its outbox folder (server/.dev-outbox). If an account exists for ${email}, its link is there.`,
};
const CONFIRMATION = {
  demo: { overline: 'Demo mode', title: 'Reset link ready', text: (email) => `Demo mode: no email is sent. If an account exists for ${email}, you can open its reset link below.` },
  'development-outbox': OUTBOX,
  'test-outbox': OUTBOX,
  // The API answers before the mail server has replied (the same answer for every address), so this
  // says a link is being emailed — never that it was delivered.
  email: { overline: 'Account recovery', title: 'Reset link requested', text: (email) => `If an account exists for ${email}, we are emailing it a secure link to set a new password.`, email: true },
};
const FALLBACK = { overline: 'Account recovery', title: 'Request received', text: (email) => `If an account exists for ${email}, a reset link has been issued.` };

/** UC-1 alternative flow A2: forgotten password → reset link. */
export default function ForgotPasswordPage() {
  useDocumentTitle('Reset Password');
  const [sent, setSent] = useState(null);
  const [serverError, setServerError] = useState('');
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm({ resolver: zodResolver(schema), defaultValues: { email: '' } });

  const onSubmit = async ({ email }) => {
    setServerError('');
    try {
      const result = await requestPasswordReset(email);
      setSent({ email, token: result.demoToken, delivery: result.delivery, minutes: result.expiresInMinutes ?? 30 });
    } catch (error) {
      setServerError(error.message);
    }
  };

  if (sent) {
    const copy = CONFIRMATION[sent.delivery] ?? FALLBACK;
    const Icon = copy.email ? MailCheck : Info;
    return (
      <AuthCard overline={copy.overline} title={copy.title} description={copy.text(sent.email)}>
        <div className="flex items-center gap-3 rounded-lg bg-secondary-fixed/30 p-4 text-on-secondary-fixed">
          <Icon className="size-6 text-secondary" aria-hidden="true" />
          <p className="font-body-sm text-body-sm">
            The link works once and expires in {sent.minutes} minutes.{copy.email ? ' If nothing arrives within a few minutes, check your spam folder or request a new link.' : ''}
          </p>
        </div>
        <div className="mt-space-md flex flex-col gap-space-sm">
          {sent.token && (
            <Button to={`${ROUTES.resetPassword}#token=${sent.token}`} fullWidth>
              Open reset link (demo)
            </Button>
          )}
          <Button to={ROUTES.login} variant="soft" fullWidth leftIcon={ArrowLeft}>
            Back to sign in
          </Button>
        </div>
      </AuthCard>
    );
  }

  return (
    <AuthCard overline="Account recovery" title="Forgot your passcode?" description="Enter the email linked to your account to request a secure reset link.">
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-space-md" noValidate>
        <FormAlert>{serverError}</FormAlert>
        <Field label="Registered Email" required error={errors.email?.message}>
          <TextInput leftIcon={Mail} type="email" autoComplete="email" placeholder="name@domain.sa" {...register('email')} />
        </Field>
        <Button type="submit" size="lg" fullWidth loading={isSubmitting}>
          Request reset link
        </Button>
        <p className="text-center font-body-sm text-body-sm text-on-surface-variant">
          Remembered it?{' '}
          <Link to={ROUTES.login} className="font-semibold text-primary hover:underline">
            Sign in
          </Link>
        </p>
      </form>
    </AuthCard>
  );
}
