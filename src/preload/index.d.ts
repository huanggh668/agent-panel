export interface PanelApi {
  ping(): string
}
declare global {
  interface Window {
    panel: PanelApi
  }
}
