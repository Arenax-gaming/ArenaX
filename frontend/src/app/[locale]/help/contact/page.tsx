import { Metadata } from "next";
import { SupportTicketForm } from "./SupportTicketForm";

export const metadata: Metadata = {
  title: "Submit a Support Ticket - ArenaX Help Centre",
  description:
    "Contact ArenaX support. Submit a ticket and track it with your reference number.",
};

export default function HelpContactPage() {
  return (
    <div className="container py-8 md:py-12">
      <section className="mx-auto max-w-2xl mb-8 text-center">
        <h1 className="font-heading text-3xl font-bold tracking-tight sm:text-4xl mb-3">
          Submit a support ticket
        </h1>
        <p className="text-muted-foreground">
          Tell us what went wrong and our team will get back to you by email.
        </p>
      </section>
      <div className="mx-auto max-w-2xl">
        <SupportTicketForm />
      </div>
    </div>
  );
}
