import { NextResponse } from "next/server";
import nodemailer from "nodemailer";
import { getLead } from "@/lib/store";
import type { Lead } from "@/lib/types";

export async function POST(req: Request) {
  const { id, to, subject, body } = (await req.json()) as {
    id: string;
    to?: string;
    subject: string;
    body: string;
  };
  const lead = await getLead(id);
  const recipient = to || lead?.email;
  if (!recipient) return NextResponse.json({ error: "No email address on this lead." }, { status: 400 });

  const host = process.env.SMTP_HOST;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  if (!host || !user || !pass)
    return NextResponse.json(
      {
        error:
          "SMTP not configured. Add SMTP_HOST / SMTP_USER / SMTP_PASS to .env (see .env.example), or use the mailto link.",
      },
      { status: 501 },
    );

  try {
    const transport = nodemailer.createTransport({
      host,
      port: Number(process.env.SMTP_PORT || 587),
      secure: Number(process.env.SMTP_PORT || 587) === 465,
      auth: { user, pass },
    });
    const info = await transport.sendMail({
      from: process.env.MAIL_FROM || user,
      to: recipient,
      subject,
      text: body,
    });
    void lead;
    return NextResponse.json({ ok: true, messageId: info.messageId, to: recipient });
  } catch (e) {
    return NextResponse.json({ error: `SMTP send failed: ${(e as Error).message}` }, { status: 502 });
  }
}
