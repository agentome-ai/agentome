import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './select';

/**
 * One filter of a list, as a rounded chip beside its search: "Any project", "Signed in". The
 * first option is the one that filters nothing.
 */
export function FilterSelect({
  label,
  value,
  onChange,
  options,
}: {
  /** The filter's name for a screen reader, as "Project". */
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger
        aria-label={label}
        className="h-8 w-auto max-w-60 rounded-full border-line-strong bg-paper"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
