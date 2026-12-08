import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './style.css'

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, {
      scope: import.meta.env.BASE_URL,
    }).catch(error => console.error('ClipForge local engine cache registration failed:', error))
  })
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode><App /></React.StrictMode>,
)

if ('storage' in navigator && navigator.storage?.persist) {
  navigator.storage.persist().then(granted => {
    console.info(granted
      ? 'ClipForge: persistent local storage granted.'
      : 'ClipForge: browser may clear local cache when storage is under pressure.')
  }).catch(error => console.warn('ClipForge persistent storage request failed:', error))
}
