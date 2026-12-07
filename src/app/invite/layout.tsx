import { RouteMessages } from "@/components/intl/route-messages";

export default function InviteLayout({ children }: { children: React.ReactNode }) {
  return <RouteMessages namespaces={["invite", "billing"]}>{children}</RouteMessages>;
}
