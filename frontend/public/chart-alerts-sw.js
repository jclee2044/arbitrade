self.addEventListener('install', event => event.waitUntil(self.skipWaiting()))
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))

self.addEventListener('push', event => {
  if (!event.data) return
  const { title, body, tag, url } = event.data.json()
  event.waitUntil(self.registration.showNotification(title, {
    body, tag, icon: '/brand/arbitrade-launch-192.png', data: { url },
  }))
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  const destination = new URL(event.notification.data?.url ?? '/', self.location.origin)
  if (destination.origin !== self.location.origin) return
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const window of windows) {
      try {
        const client = await window.navigate(destination.href)
        if (client) return await client.focus()
      } catch {
        // A different browser window may have closed while handling the tap.
      }
    }
    return self.clients.openWindow(destination.href)
  })())
})
