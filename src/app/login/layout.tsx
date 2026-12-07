import { RouteMessages } from "@/components/intl/route-messages";

export default function LoginLayout({ children }: { children: React.ReactNode }) {
  return <RouteMessages namespaces={["auth", "nav"]}>{children}</RouteMessages>;
}
