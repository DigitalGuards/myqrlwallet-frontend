import type { ReactNode } from "react";
import { cn } from "@/utils/cn";
import { isIOSNativeApp } from "@/utils/nativeApp";

/**
 * In the iPhone app this type stands for every file. It opens the Files app,
 * which hands over the exact file. Without a type the app offers the camera and
 * the photo library first, and the library converts its pictures: the seal
 * would fit a copy that nobody keeps.
 */
const EXACT_FILE = "application/octet-stream";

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
        accept={isIOSNativeApp() ? EXACT_FILE : undefined}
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
