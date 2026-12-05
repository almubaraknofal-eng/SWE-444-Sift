/** Message keys cannot contain dots: the field "fees.annualFee" is labelled by "fees_annualFee". */
export function fieldLabel(fields: Record<string, string>, key: string): string {
  return fields[key.replace(".", "_")] ?? key;
}
