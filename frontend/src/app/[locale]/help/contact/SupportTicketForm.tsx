"use client";

import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { useAuth } from "@/hooks/useAuth";
import {
  SUPPORT_TICKET_CATEGORIES,
  submitSupportTicket,
  validateAttachment,
  validateSupportTicket,
  type SupportTicketErrors,
  type SupportTicketInput,
} from "@/lib/supportTickets";

const EMPTY: SupportTicketInput = {
  category: "",
  subject: "",
  description: "",
  email: "",
  username: "",
  attachment: null,
};

export function SupportTicketForm() {
  const { user } = useAuth();
  const [values, setValues] = useState<SupportTicketInput>(EMPTY);
  const [errors, setErrors] = useState<SupportTicketErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [reference, setReference] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // Pre-populate email and username for logged-in users.
  useEffect(() => {
    if (!user) return;
    setValues((v) => ({
      ...v,
      email: v.email || user.email || "",
      username: v.username || user.username || "",
    }));
  }, [user]);

  const set = <K extends keyof SupportTicketInput>(
    key: K,
    value: SupportTicketInput[K],
  ) => {
    setValues((v) => ({ ...v, [key]: value }));
    setErrors((e) => ({ ...e, [key]: undefined }));
  };

  const onFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    const error = validateAttachment(file);
    if (error) {
      setErrors((prev) => ({ ...prev, attachment: error }));
      setValues((v) => ({ ...v, attachment: null }));
      if (fileRef.current) fileRef.current.value = "";
      return;
    }
    set("attachment", file);
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    const found = validateSupportTicket(values);
    setErrors(found);
    if (Object.values(found).some(Boolean)) return;

    setSubmitting(true);
    try {
      const result = await submitSupportTicket(values);
      setReference(result.reference);
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : "Failed to submit ticket.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (reference) {
    return (
      <div
        role="status"
        className="rounded-lg border border-green-500/40 bg-green-500/10 p-6 text-center"
      >
        <h2 className="text-xl font-semibold mb-2">Ticket submitted</h2>
        <p className="text-muted-foreground mb-4">
          Your ticket reference number is
        </p>
        <p className="font-mono text-2xl font-bold" data-testid="ticket-reference">
          {reference}
        </p>
        <p className="text-sm text-muted-foreground mt-4">
          Keep this reference for any follow-up. We&apos;ll reply to{" "}
          {values.email}.
        </p>
        <Button
          type="button"
          className="mt-6"
          onClick={() => {
            setReference(null);
            setValues({
              ...EMPTY,
              email: user?.email ?? "",
              username: user?.username ?? "",
            });
            if (fileRef.current) fileRef.current.value = "";
          }}
        >
          Submit another ticket
        </Button>
      </div>
    );
  }

  const fieldError = (key: keyof SupportTicketInput) =>
    errors[key] ? (
      <p id={`${key}-error`} role="alert" className="text-sm text-red-500 mt-1">
        {errors[key]}
      </p>
    ) : null;

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="ticket-email" className="block text-sm font-medium mb-1">
            Email
          </label>
          <Input
            id="ticket-email"
            type="email"
            value={values.email}
            readOnly={Boolean(user?.email)}
            onChange={(e) => set("email", e.target.value)}
            aria-invalid={Boolean(errors.email)}
            aria-describedby={errors.email ? "email-error" : undefined}
          />
          {fieldError("email")}
        </div>
        <div>
          <label htmlFor="ticket-username" className="block text-sm font-medium mb-1">
            Username
          </label>
          <Input
            id="ticket-username"
            value={values.username}
            readOnly={Boolean(user?.username)}
            onChange={(e) => set("username", e.target.value)}
            placeholder="Optional"
          />
        </div>
      </div>

      <div>
        <label htmlFor="ticket-category" className="block text-sm font-medium mb-1">
          Category <span aria-hidden="true">*</span>
        </label>
        <select
          id="ticket-category"
          required
          value={values.category}
          onChange={(e) =>
            set("category", e.target.value as SupportTicketInput["category"])
          }
          aria-invalid={Boolean(errors.category)}
          aria-describedby={errors.category ? "category-error" : undefined}
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
        >
          <option value="">Select a category…</option>
          {SUPPORT_TICKET_CATEGORIES.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
        {fieldError("category")}
      </div>

      <div>
        <label htmlFor="ticket-subject" className="block text-sm font-medium mb-1">
          Subject <span aria-hidden="true">*</span>
        </label>
        <Input
          id="ticket-subject"
          required
          maxLength={150}
          value={values.subject}
          onChange={(e) => set("subject", e.target.value)}
          aria-invalid={Boolean(errors.subject)}
          aria-describedby={errors.subject ? "subject-error" : undefined}
        />
        {fieldError("subject")}
      </div>

      <div>
        <label htmlFor="ticket-description" className="block text-sm font-medium mb-1">
          Description <span aria-hidden="true">*</span>
        </label>
        <textarea
          id="ticket-description"
          required
          rows={6}
          value={values.description}
          onChange={(e) => set("description", e.target.value)}
          aria-invalid={Boolean(errors.description)}
          aria-describedby={errors.description ? "description-error" : undefined}
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
        />
        {fieldError("description")}
      </div>

      <div>
        <label htmlFor="ticket-attachment" className="block text-sm font-medium mb-1">
          Attachment <span className="text-muted-foreground">(optional, max 5 MB)</span>
        </label>
        <input
          ref={fileRef}
          id="ticket-attachment"
          type="file"
          onChange={onFileChange}
          aria-invalid={Boolean(errors.attachment)}
          aria-describedby={errors.attachment ? "attachment-error" : undefined}
          className="block w-full text-sm"
        />
        {fieldError("attachment")}
      </div>

      {submitError && (
        <p role="alert" className="text-sm text-red-500">
          {submitError}
        </p>
      )}

      <Button type="submit" disabled={submitting} className="w-full">
        {submitting ? "Submitting…" : "Submit ticket"}
      </Button>
    </form>
  );
}
