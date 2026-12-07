import { RouteMessages } from "@/components/intl/route-messages";

export default function LoyaltyLayout({ children }: { children: React.ReactNode }) {
  return <RouteMessages namespaces={["loyalty", "billing"]}>{children}</RouteMessages>;
}
