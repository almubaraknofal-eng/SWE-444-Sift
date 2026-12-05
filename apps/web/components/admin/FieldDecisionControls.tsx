"use client";
type Decision = "unreviewed" | "accepted" | "edited" | "rejected";
/** Shared per-field controls for SFT-64 extraction review and SFT-72 change review. */
export function FieldDecisionControls({
  name,
  value,
  labels,
  onChange,
  choices = ["unreviewed", "accepted", "edited", "rejected"],
}: {
  name: string;
  value: Decision;
  labels: Record<Decision, string>;
  onChange: (decision: Decision) => void;
  choices?: readonly Decision[];
}) {
  return (
    <div className="flex flex-wrap gap-3">
      {choices.map((decision) => (
        <label
          key={decision}
          className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-label"
        >
          <input
            type="radio"
            name={name}
            value={decision}
            checked={value === decision}
            onChange={() => onChange(decision)}
          />
          {labels[decision]}
        </label>
      ))}
    </div>
  );
}
