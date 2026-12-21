import { API_BASE } from "./constants";
import { pinnedFetch } from "../api/certificatePinning";

/** Max attachment size accepted by the support ticket form (5 MB). */
export const SUPPORT_ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;

export const SUPPORT_TICKET_CATEGORIES = [
  { value: "account", label: "Account & login" },
  { value: "payments", label: "Payments & wallet" },
  { value: "tournaments", label: "Tournaments & matches" },
  { value: "technical", label: "Technical issue / bug" },
  { value: "report", label: "Report a player" },
  { value: "other", label: "Other" },
] as const;

export type SupportTicketCategory =
  (typeof SUPPORT_TICKET_CATEGORIES)[number]["value"];

export interface SupportTicketInput {
  category: SupportTicketCategory | "";
  subject: string;
  description: string;
  email: string;
  username: string;
  attachment: File | null;
}

export type SupportTicketErrors = Partial<
  Record<keyof SupportTicketInput, string>
>;

export interface SupportTicketResult {
  /** Human-readable ticket reference shown to the user, e.g. `TCK-12345`. */
  reference: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateAttachment(file: File | null): string | undefined {
  if (file && file.size > SUPPORT_ATTACHMENT_MAX_BYTES) {
    return "Attachment must be 5 MB or smaller.";
  }
  return undefined;
}

export function validateSupportTicket(
  input: SupportTicketInput,
): SupportTicketErrors {
  const errors: SupportTicketErrors = {};
  if (!input.category) errors.category = "Please choose a category.";
  if (!input.subject.trim()) errors.subject = "Subject is required.";
  else if (input.subject.trim().length > 150)
    errors.subject = "Subject must be 150 characters or fewer.";
  if (!input.description.trim())
    errors.description = "Description is required.";
  else if (input.description.trim().length < 20)
    errors.description = "Please describe the issue in at least 20 characters.";
  if (!EMAIL_RE.test(input.email.trim()))
    errors.email = "A valid email address is required.";
  const attachmentError = validateAttachment(input.attachment);
  if (attachmentError) errors.attachment = attachmentError;
  return errors;
}

/**
 * Submits a support ticket via `POST /support/tickets` as multipart form data
 * (so the optional attachment can be included) and returns the reference
 * number the backend assigned.
 */
export async function submitSupportTicket(
  input: SupportTicketInput,
): Promise<SupportTicketResult> {
  const body = new FormData();
  body.append("category", input.category);
  body.append("subject", input.subject.trim());
  body.append("description", input.description.trim());
  body.append("email", input.email.trim());
  if (input.username) body.append("username", input.username);
  if (input.attachment) body.append("attachment", input.attachment);

  // No Content-Type header: the browser sets the multipart boundary.
  const response = await pinnedFetch(`${API_BASE}/support/tickets`, {
    method: "POST",
    body,
    credentials: "include",
  });

  const json = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      (json && (json.message || json.error)) ||
        `Failed to submit ticket (HTTP ${response.status})`,
    );
  }

  const data = json?.data ?? json ?? {};
  const reference =
    data.reference ?? data.ticket_reference ?? data.ticket_number ?? data.id;
  if (reference === undefined || reference === null || reference === "") {
    throw new Error("Ticket created but no reference number was returned.");
  }
  return { reference: String(reference) };
}
