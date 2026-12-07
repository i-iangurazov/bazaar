import { RouteMessages } from "@/components/intl/route-messages";

export default function ResetLayout({ children }: { children: React.ReactNode }) {
  return <RouteMessages namespaces={["reset", "billing"]}>{children}</RouteMessages>;
}
