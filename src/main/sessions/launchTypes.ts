export interface LaunchSpec {
  command: string
  args: string[]
  env: Record<string, string>
  codexHome: string | null
}

export function baseEnvObject(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) if (typeof v === 'string') out[k] = v
  return out
}
