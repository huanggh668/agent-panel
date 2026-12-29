import { createRoot } from 'react-dom/client'
import App from './App'
import PopoutApp from './components/PopoutApp'
import './styles.css'

const popoutTaskId = new URLSearchParams(window.location.search).get('popout')

createRoot(document.getElementById('root')!).render(
  popoutTaskId ? <PopoutApp taskId={popoutTaskId} /> : <App />
)
