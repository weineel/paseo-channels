import type { AriaRole, ComponentProps, CSSProperties, ReactNode } from 'react';
import type * as ui from '@getpaseo/plugin/client/ui';

export const Keyboard = { dismiss() {} };
export const AccessibilityInfo = { setAccessibilityFocus() {} };
export function findNodeHandle() { return null; }

type NativeStyle = CSSProperties & {
  paddingHorizontal?: CSSProperties['padding'];
  paddingVertical?: CSSProperties['padding'];
};
type NativeProps = {
  children?: ReactNode;
  style?: NativeStyle;
  role?: AriaRole;
  accessibilityLabel?: string;
  accessibilityHint?: string;
};

function nativeStyle(style: NativeStyle = {}): CSSProperties {
  const { paddingHorizontal, paddingVertical, ...rest } = style;
  return {
    paddingLeft: paddingHorizontal,
    paddingRight: paddingHorizontal,
    paddingTop: paddingVertical,
    paddingBottom: paddingVertical,
    borderTopStyle: rest.borderTopWidth ? 'solid' : undefined,
    borderStyle: rest.borderWidth ? 'solid' : undefined,
    ...rest,
  };
}

export function View({ children, style, role, accessibilityLabel }: NativeProps) {
  return (
    <div
      role={role}
      aria-label={accessibilityLabel}
      style={{ display: 'flex', flexDirection: 'column', ...nativeStyle(style) }}
    >
      {children}
    </div>
  );
}

export function ScrollView({ children, style, role, accessibilityLabel }: NativeProps) {
  return (
    <div role={role} aria-label={accessibilityLabel} style={{ overflow: 'auto', ...nativeStyle(style) }}>
      {children}
    </div>
  );
}

export function Text({ children, style }: NativeProps) {
  return <span style={nativeStyle(style)}>{children}</span>;
}

export function Pressable({
  children,
  style,
  onPress,
  accessibilityLabel,
  accessibilityHint,
  accessibilityState,
  disabled,
}: NativeProps & {
  onPress(): void;
  accessibilityState?: { selected?: boolean; disabled?: boolean };
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={accessibilityLabel}
      aria-description={accessibilityHint}
      aria-selected={accessibilityState?.selected}
      disabled={disabled ?? accessibilityState?.disabled}
      onClick={onPress}
      style={{ display: 'flex', flexDirection: 'column', ...nativeStyle(style) }}
    >
      {children}
    </button>
  );
}

// The harness supplies the host-owned widgets; all plugin screen logic and the RPC client are real.
export function Icon({ name, size }: ComponentProps<typeof ui.Icon>) {
  return <span aria-hidden="true" data-host-icon={name} style={{ width: size, height: size }} />;
}

export function FlatList() {
  throw new Error('Native list is unavailable in the web settings fixture');
}

export function Image() {
  throw new Error('Native image is unavailable in the web settings fixture');
}

export const Modal = {
  Content() {
    throw new Error('Native modal is unavailable in the web settings fixture');
  },
};

export function SettingsSection({ title, children }: ComponentProps<typeof ui.SettingsSection>) {
  return (
    <section aria-label={title}>
      <h2>{title}</h2>
      {children}
    </section>
  );
}
export function SettingsCard({ children }: ComponentProps<typeof ui.SettingsCard>) {
  return <div>{children}</div>;
}
export function SettingsRow({ label, hint, error, children }: ComponentProps<typeof ui.SettingsRow>) {
  return (
    <div>
      {label} {hint} {children}
      {error && <div role="alert">{error}</div>}
    </div>
  );
}
export function SettingsInput(props: ComponentProps<typeof ui.SettingsInput>) {
  return (
    <label>
      {props.label}
      {props.hint && <small>{props.hint}</small>}
      <input
        aria-label={props.label}
        type={props.secureTextEntry ? 'password' : 'text'}
        disabled={props.disabled}
        defaultValue={props.initialValue}
        onChange={(e) => props.onChangeText(e.target.value)}
      />
    </label>
  );
}
export function SettingsSelect(props: ComponentProps<typeof ui.SettingsSelect>) {
  return (
    <label>
      {props.label}
      <select
        aria-label={props.label}
        disabled={props.disabled}
        value={props.value}
        onChange={(e) => props.onValueChange(e.target.value)}
      >
        {props.options.map((item) => (
          <option key={item.value} value={item.value}>
            {item.label}
          </option>
        ))}
      </select>
    </label>
  );
}
export function SettingsSwitch(props: ComponentProps<typeof ui.SettingsSwitch>) {
  return (
    <label>
      {props.label}
      <input
        aria-label={props.label}
        type="checkbox"
        checked={props.value}
        disabled={props.disabled}
        onChange={(e) => props.onValueChange(e.target.checked)}
      />
      {props.hint && <small>{props.hint}</small>}
      {props.error && <small role="alert">{props.error}</small>}
    </label>
  );
}
export function SettingsAction(props: ComponentProps<typeof ui.SettingsAction>) {
  return (
    <div>
      {props.label} {props.hint}{' '}
      {props.error && <span role="alert">{props.error}</span>}
      <button disabled={props.disabled} onClick={props.onPress}>
        {props.actionLabel}
      </button>
    </div>
  );
}
export const copyText = async (value: string) => navigator.clipboard.writeText(value);
