import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from "lucide-react";

type Variant = "error" | "success" | "warning" | "info";

interface Props {
  variant: Variant;
  message: string;
  onDismiss?: () => void;
  className?: string;
}

const STYLES: Record<Variant, { container: string; icon: typeof AlertCircle; role: "alert" | "status" }> = {
  error: {
    container: "border-red-800 bg-red-950/60 text-red-300",
    icon: AlertCircle,
    role: "alert",
  },
  success: {
    container: "border-emerald-800/70 bg-emerald-950/50 text-emerald-300",
    icon: CheckCircle2,
    role: "status",
  },
  warning: {
    container: "border-amber-800/70 bg-amber-950/50 text-amber-300",
    icon: AlertTriangle,
    role: "status",
  },
  info: {
    container: "border-sky-800/70 bg-sky-950/50 text-sky-300",
    icon: Info,
    role: "status",
  },
};

export function AlertBanner({ variant, message, onDismiss, className = "" }: Props) {
  if (!message) return null;
  const cfg = STYLES[variant];
  const Icon = cfg.icon;

  return (
    <div
      role={cfg.role}
      className={`flex items-start justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${cfg.container} ${className}`}
    >
      <div className="flex items-start gap-2">
        <Icon className="mt-0.5 h-4 w-4 shrink-0" />
        <span className="break-words">{message}</span>
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Đóng thông báo"
          className="rounded p-0.5 opacity-70 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
