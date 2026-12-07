import { RouteMessages } from "@/components/intl/route-messages";

export default function SignupLayout({ children }: { children: React.ReactNode }) {
  return <RouteMessages namespaces={["signup", "billing"]}>{children}</RouteMessages>;
}
