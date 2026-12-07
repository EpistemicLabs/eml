// The fields of a Qwen Code endpoint: an OpenAI-compatible base URL, the model its sessions use and its key. Adding an
// API (Settings › Subscriptions & APIs) and setting the endpoint of an agent without its own environment (Settings ›
// Agents) both use them.
import { Input } from '@/shared/view/ui';

export type QwenEndpointDraft = { baseUrl: string; model: string; apiKey: string };

export default function QwenEndpointFields({ value, onChange, disabled, keyPlaceholder }: {
  value: QwenEndpointDraft;
  onChange: (next: QwenEndpointDraft) => void;
  disabled?: boolean;
  /** What an empty key means where the fields are used. */
  keyPlaceholder: string;
}) {
  const field = (label: string, key: keyof QwenEndpointDraft, placeholder: string) => (
    <label className="flex flex-col gap-1 text-ui text-muted-foreground">
      {label}
      <Input
        value={value[key]}
        onChange={(e) => onChange({ ...value, [key]: e.target.value })}
        type={key === 'apiKey' ? 'password' : undefined}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
        disabled={disabled}
        className="font-code text-ui"
      />
    </label>
  );
  return (
    <>
      {field('Base URL', 'baseUrl', 'https://…/v1')}
      {field('Model', 'model', 'qwen3-coder-plus')}
      {field('API key', 'apiKey', keyPlaceholder)}
    </>
  );
}
