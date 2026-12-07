export const qzTrayErrorMessageKey = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error ?? "");
  const normalized = message.toLowerCase();
  if (message === "qzPrinterMissing") return "qzPrinterMissing";
  if (message === "qzNotInstalled") return "qzNotInstalled";
  if (message === "qzNotConnected" || normalized.includes("connect")) return "qzNotConnected";
  if (normalized.includes("qzsignaturemissing")) return "qzSignatureMissing";
  if (normalized.includes("qzsigningnotconfigured")) return "qzSignatureMissing";
  if (normalized.includes("qzcertificatekeymismatch")) return "qzCertificateMismatch";
  if (normalized.includes("qzcertificatemismatch")) return "qzCertificateMismatch";
  if (normalized.includes("qzcertificatemissing")) return "qzCertificateMissing";
  if (normalized.includes("certificate") || normalized.includes("sign")) return "qzCertificateError";
  if (normalized.includes("printer") && normalized.includes("not")) return "qzPrinterNotFound";
  if (normalized.includes("timeout")) return "qzTimeout";
  return "qzPrintFailed";
};
