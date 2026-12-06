// Settings › Plugins › WhatsApp: linking a sign-in's number as a device of the user's phone, through the channel
// bridge (host plugins-api.ts device-link routes). The terms warning first; a QR code to scan as the one filled
// action, a pairing code for the number beside it. While linking the page asks every two seconds how far it is; a
// code that ran out says so and starts afresh. Linked, it names the number and can be unlinked.
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';

import { BridgeNotReady, type ConnectionView, type LinkStatus, useDeviceLinkStatus, useStartDeviceLink, useUnlinkDevice } from '@/lib/plugins-admin';
import { cn } from '@/lib/utils';
import { Button, HUE, Input } from '@/shared/view/ui';

/** What a link's state says, as the sign-in's line shows it. */
export function linkWords(link: Pick<LinkStatus, 'state' | 'phone'> | null | undefined): string {
  switch (link?.state) {
    case 'connected': return link.phone ? `Linked as ${link.phone}` : 'Linked';
    case 'connecting': return 'Connecting';
    case 'linking': return 'Waiting for your phone';
    case 'logged_out': return 'Ended on the phone: link it again';
    case 'replaced': return 'Another program took the link over';
    default: return 'Not linked';
  }
}

/** A pairing code as WhatsApp shows it on the phone: two groups of four. */
const grouped = (code: string) => (code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code);

function QrImage({ qr }: { qr: string }) {
  const [svg, setSvg] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    QRCode.toString(qr, { type: 'svg', margin: 2 }).then((text) => { if (!gone) setSvg(text); }, () => { if (!gone) setSvg(null); });
    return () => { gone = true; };
  }, [qr]);
  if (!svg) return <p className="m-0 text-ui text-muted-foreground">Making the QR code…</p>;
  // White behind the code in either theme: a phone's camera reads dark on light.
  return <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`} alt="QR code to link WhatsApp" className="size-56 rounded-lg bg-white p-2" />;
}

export function DeviceLink({ connection }: { connection: ConnectionView }) {
  const start = useStartDeviceLink();
  const unlink = useUnlinkDevice();
  const [attempt, setAttempt] = useState<'qr' | 'code' | null>(null);
  const [codeForm, setCodeForm] = useState(false);
  const [phone, setPhone] = useState('');
  const watching = attempt !== null;
  const read = useDeviceLinkStatus(connection.id, watching);
  const live: LinkStatus | null = watching ? (read.data ?? start.data ?? null) : null;
  const shown = live ?? connection.link ?? null;
  const ranOut = watching && live?.state === 'unlinked';
  const notReady = (read.error ?? start.error) instanceof BridgeNotReady;
  const problem = !notReady ? (start.error ?? read.error)?.message : null;

  useEffect(() => {
    // Linked, or the code ran out: nothing more to ask for.
    if (watching && live && live.state !== 'linking' && live.state !== 'connecting') setAttempt(null);
  }, [watching, live]);
  const [expired, setExpired] = useState(false);
  useEffect(() => { if (ranOut) setExpired(true); }, [ranOut]);

  const begin = (method: 'qr' | 'code') => {
    setExpired(false);
    setAttempt(method);
    start.mutate({ connectionId: connection.id, method, ...(method === 'code' ? { phoneNumber: phone.trim() } : {}) });
  };

  if (shown?.state === 'connected' || shown?.state === 'connecting') {
    return (
      <div className="flex flex-wrap items-center gap-2 py-2.5">
        <span className="text-ui text-foreground">{linkWords(shown)}</span>
        <Button variant="outline" size="sm" loading={unlink.isPending} onClick={() => unlink.mutate(connection.id)}>Unlink</Button>
        {unlink.isError && <p role="alert" className="m-0 w-full text-ui text-stopped-ink">{unlink.error.message}</p>}
      </div>
    );
  }

  const again = shown?.state === 'logged_out' || shown?.state === 'replaced';
  return (
    <div className="flex flex-col items-start gap-3 py-2.5">
      <p className={cn('m-0 max-w-prose text-ui leading-4.5', HUE.warn.ink)}>
        WhatsApp's terms do not allow linking a program like this, and WhatsApp may block the number: use one you can afford to lose.
        Open WhatsApp on the phone at least every 14 days, or the link ends.
      </p>
      {expired && <p className="m-0 text-ui text-muted-foreground">The code ran out before it was used. Link with a new one.</p>}
      {attempt === 'qr' && live?.qr && (
        <div className="flex flex-col items-start gap-2">
          <QrImage qr={live.qr} />
          <p className="m-0 max-w-prose text-ui text-muted-foreground">On the phone: WhatsApp › Settings › Linked devices › Link a device, then scan this. It renews itself until you do.</p>
        </div>
      )}
      {attempt === 'code' && live?.pairingCode && (
        <div className="flex flex-col items-start gap-1">
          <span className="font-code text-title tracking-label tabular-nums">{grouped(live.pairingCode)}</span>
          <p className="m-0 max-w-prose text-ui text-muted-foreground">On the phone: WhatsApp › Settings › Linked devices › Link a device › Link with phone number instead, then enter this code.</p>
        </div>
      )}
      {watching && !live?.qr && !live?.pairingCode && !notReady && <p className="m-0 text-ui text-muted-foreground">Asking WhatsApp for a code…</p>}
      {notReady && <p className="m-0 text-ui text-muted-foreground">The channel bridge starts with this sign-in; the code comes in a moment.</p>}
      {problem && <p role="alert" className="m-0 text-ui text-stopped-ink">{problem}</p>}
      {!watching && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => begin('qr')}>{again ? 'Link again with a QR code' : 'Link with a QR code'}</Button>
          {!codeForm && <Button variant="ghost" size="sm" onClick={() => setCodeForm(true)}>Use a pairing code instead</Button>}
        </div>
      )}
      {!watching && codeForm && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); begin('code'); }}>
          <label className="flex flex-col gap-1 text-ui text-muted-foreground">
            The phone number, in international form
            <Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+49 170 1234567" inputMode="tel" autoComplete="off" />
          </label>
          <Button type="submit" variant="outline" size="sm" disabled={phone.replace(/\D/g, '').length < 6}>Get a pairing code</Button>
        </form>
      )}
    </div>
  );
}
