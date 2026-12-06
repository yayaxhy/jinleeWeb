import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { validDispatchDraft } from '@/lib/dispatch-draft';

// This handoff opens the existing confirmation form. Only the console can submit a dispatch.
export async function POST(request: Request) {
  const form = await request.formData();
  const draft = { game: form.get('game'), requirement: form.get('requirement') };
  if (!validDispatchDraft(draft)) {
    return new Response(null, { status: 303, headers: { Location: '/newhome#order' } });
  }
  const id = randomUUID();
  const response = new NextResponse(null, {
    status: 303,
    headers: { Location: '/console?tab=dispatches&draft=' + id, 'Cache-Control': 'no-store' },
  });
  response.cookies.set('guild_order_draft', Buffer.from(JSON.stringify({ id, ...draft })).toString('base64url'), {
    path: '/console', httpOnly: true, sameSite: 'lax', maxAge: 600, secure: process.env.NODE_ENV === 'production',
  });
  return response;
}
