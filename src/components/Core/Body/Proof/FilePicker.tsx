import type { ReactNode } from "react";
import { cn } from "@/utils/cn";

/** Whatever is inside opens the file dialog when it is pressed. */
export function FilePicker({
  onFiles,
  disabled = false,
  className,
  children,
}: {
  onFiles: (files: readonly File[]) => void;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <label
      className={cn(
        "rounded-md has-focus-visible:outline-none has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-offset-2 has-focus-visible:ring-offset-background",
        disabled ? "pointer-events-none opacity-50" : "cursor-pointer",
        className,
      )}
    >
      <input
        type="file"
        className="sr-only"
        disabled={disabled}
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          // Choosing the same file again has to count as well.
          event.target.value = "";
          if (files.length > 0) onFiles(files);
        }}
      />
      {children}
    </label>
  );
}
