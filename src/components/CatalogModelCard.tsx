import type { ComponentPropsWithoutRef } from "react";
import { clsx } from "clsx";

export function CatalogModelCard({ className, ...props }: ComponentPropsWithoutRef<"div">) {
  return <div className={clsx("model-card min-w-0 rounded-2xl border p-3.5", className)} {...props} />;
}
