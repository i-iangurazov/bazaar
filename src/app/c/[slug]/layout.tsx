import { bazaarCatalogFontStylesheetHref } from "@/lib/catalogFonts";
import { RouteMessages } from "@/components/intl/route-messages";

const PublicCatalogLayout = ({ children }: { children: React.ReactNode }) => (
  <>
    <link rel="stylesheet" href={bazaarCatalogFontStylesheetHref} />
    <RouteMessages namespaces={["catalogPublic", "billing"]}>{children}</RouteMessages>
  </>
);

export default PublicCatalogLayout;
