// Settings › EML Plugins › Add plugin › Your own server: any MCP server, by command or
// URL, becomes a custom plugin with an mcp part, on in the space it is added to. Its secret values are stored
// once in a sign-in of its own; the plain ones go into the plugin.
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';

import { idFromName, useAddCustomMcp } from '@/lib/plugins-admin';
import { cn } from '@/lib/utils';
import { Button, HUE, Input } from '@/shared/view/ui';

import SettingsSegmented from '../SettingsSegmented';

type Row = { name: string; value: string; secret: boolean };

/** A value row's fields: compact, in the code font. */
const ROW_FIELD = 'min-h-(--target-min) px-2 font-code text-ui';

/** A command line split into the command and its arguments, at spaces outside quotes. */
export function splitCommand(line: string): string[] {
  return [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
}

export default function AddCustomMcp({ spaceId, onAdded }: { spaceId: string; onAdded: (id: string) => void }) {
  const add = useAddCustomMcp();
  const [name, setName] = useState('');
  const [transport, setTransport] = useState<'stdio' | 'http'>('stdio');
  const [target, setTarget] = useState('');
  const [rows, setRows] = useState<Row[]>([{ name: '', value: '', secret: true }]);

  const id = idFromName(name);
  // An empty row left over is no value.
  const values = rows.filter((r) => r.name !== '' || r.value !== '');
  const valuesOk = values.every((r) => /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(r.name) && r.value !== '');
  const parts = splitCommand(target.trim());
  const complete = id !== '' && parts.length > 0 && valuesOk;
  const setRow = (index: number, change: Partial<Row>) => setRows(rows.map((r, i) => (i === index ? { ...r, ...change } : r)));

  return (
    <div className="flex flex-col gap-4">
      <p className="rounded-lg bg-(--color-v2-band) px-3 py-2.5 text-body text-foreground">
        <b className={cn('font-semibold', HUE.warn.ink)}>Runs with your user rights.</b> The server starts as its own process on the cockpit's machine and can do what your user can. It only gets the values you enter here. From another device it can be added once remote access lets the shell in too (eml-cockpit remote shell on).
      </p>
      <form
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          const [command, ...args] = parts;
          add.mutate(
            { id, name: name.trim(), transport, target: transport === 'stdio' ? command : target.trim(), args: transport === 'stdio' ? args : [], values, spaces: [spaceId] },
            { onSuccess: () => onAdded(id) },
          );
        }}
      >
        <label className="flex flex-col gap-1 text-body">
          <span className="text-ui font-semibold text-(--color-v2-faint)">Name</span>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Pipedrive" autoComplete="off" />
          {id && <span className="font-code text-ui text-muted-foreground">its tools: mcp__{id}__…</span>}
        </label>
        <div className="flex flex-col items-start gap-1 text-body">
          <span className="text-ui font-semibold text-(--color-v2-faint)">How it runs</span>
          <SettingsSegmented
            value={transport}
            options={[{ value: 'stdio', label: 'Command (stdio)' }, { value: 'http', label: 'URL (HTTP)' }]}
            onChange={setTransport}
            ariaLabel="How it runs"
          />
        </div>
        <label className="flex flex-col gap-1 text-body">
          <span className="text-ui font-semibold text-(--color-v2-faint)">Command or URL</span>
          <Input value={target} onChange={(e) => setTarget(e.target.value)} placeholder={transport === 'stdio' ? 'npx -y @vendor/mcp-server' : 'https://mcp.example.com/mcp'} autoComplete="off" className="font-code" />
        </label>
        <div className="flex flex-col gap-1.5 text-body">
          <span className="text-ui font-semibold text-(--color-v2-faint)">{transport === 'stdio' ? 'Environment and secrets' : 'Headers and secrets'}</span>
          {rows.map((row, index) => (
            <div key={index} className="flex flex-wrap items-center gap-1.5">
              <Input aria-label="Variable name" value={row.name} onChange={(e) => setRow(index, { name: e.target.value })} placeholder={transport === 'stdio' ? 'API_KEY' : 'Authorization'} className={cn('w-40', ROW_FIELD)} />
              <Input aria-label={row.secret ? 'Secret value' : 'Value'} type={row.secret ? 'password' : 'text'} autoComplete="off" value={row.value} onChange={(e) => setRow(index, { value: e.target.value })} className={cn('w-auto min-w-0 flex-1', ROW_FIELD)} />
              <Button variant="ghost" size="sm" aria-pressed={row.secret} onClick={() => setRow(index, { secret: !row.secret })} title="Switch between secret and plain" className="aria-pressed:text-foreground">
                {row.secret ? 'Secret' : 'Plain'}
              </Button>
              <Button variant="ghost" size="icon-sm" aria-label="Remove this value" onClick={() => setRows(rows.filter((_, i) => i !== index))}>
                <Trash2 aria-hidden="true" />
              </Button>
            </div>
          ))}
          <Button variant="outline" size="sm" className="self-start" onClick={() => setRows([...rows, { name: '', value: '', secret: true }])}>
            <Plus aria-hidden="true" /> Add a value
          </Button>
          <span className="text-ui text-muted-foreground">Secrets are stored once, readable by the owner only, and never shown again.</span>
        </div>
        <Button type="submit" className="self-start" disabled={!complete} loading={add.isPending}>Add plugin</Button>
        {add.isError && <p role="alert" className="text-ui leading-4.5 text-stopped-ink">{add.error.message}</p>}
      </form>
    </div>
  );
}
