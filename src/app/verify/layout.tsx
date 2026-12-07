import { RouteMessages } from "@/components/intl/route-messages";

export default function VerifyLayout({ children }: { children: React.ReactNode }) {
  return <RouteMessages namespaces={["verify", "billing"]}>{children}</RouteMessages>;
}
