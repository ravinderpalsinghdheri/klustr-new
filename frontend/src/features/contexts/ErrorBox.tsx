export function ErrorBox({ message }: { message: string }) {
  return (
    <p
      role="alert"
      className="break-words rounded border border-destructive/40 bg-destructive/10 p-2 font-mono text-xs text-destructive"
    >
      {message}
    </p>
  )
}
