import { RouteMessages } from "@/components/intl/route-messages";

export default function RegisterBusinessLayout({ children }: { children: React.ReactNode }) {
  return <RouteMessages namespaces={["registerBusiness", "billing"]}>{children}</RouteMessages>;
}
