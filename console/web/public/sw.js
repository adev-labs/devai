// DevAI Console: push notifications. No page caching: Console always shows fresh data.
self.addEventListener("push", (event) => {
  let msg = { title: "DevAI Console", body: "", url: "/" };
  try {
    msg = { ...msg, ...event.data.json() };
  } catch {
    /* a push without a payload */
  }
  event.waitUntil(self.registration.showNotification(msg.title, { body: msg.body, data: { url: msg.url }, icon: "/icon-192.png", badge: "/icon-192.png" }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if ("focus" in c) {
          c.navigate(url);
          return c.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});
