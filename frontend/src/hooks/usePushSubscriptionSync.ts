import { useEffect } from "react";
import { runPushSetup } from "../lib/pushSetup";
import {
  isPushSupported,
  subscribeToPush,
  getExistingSubscription,
} from "../lib/push";
import * as api from "../api";

function renewSubscription() {
  return runPushSetup(async () => {
    if (!isPushSupported()) return;
    if (
      typeof Notification === "undefined" ||
      Notification.permission !== "granted"
    )
      return;

    const [{ notifiers }, existingSub] = await Promise.all([
      api.getNotifiers(),
      getExistingSubscription(),
    ]);

    const webpushNotifier = notifiers.find((n) => n.provider === "webpush");
    if (!webpushNotifier) return;

    // Re-subscribe if the notifier is disabled or the browser has no active subscription
    if (!webpushNotifier.enabled || !existingSub) {
      const { publicKey } = await api.getVapidPublicKey();
      const subscription = await subscribeToPush(publicKey);
      await api.updateNotifier(webpushNotifier.id, {
        config: subscription,
        enabled: true,
      });
    }
  });
}

// Signed-out guard: App remounts on every identity change, so a 401 here would
// re-trigger this mount check forever and drain the per-IP write rate limit.
export function usePushSubscriptionSync(signedIn: boolean) {
  useEffect(() => {
    if (!signedIn || !isPushSupported()) return;

    // Mount-time health check — catches SW updates that happened while no tab was open
    renewSubscription().catch(() => {});

    // controllerchange fires when a new SW takes control of this tab
    const handleControllerChange = () => {
      renewSubscription().catch(() => {});
    };

    navigator.serviceWorker.addEventListener(
      "controllerchange",
      handleControllerChange,
    );
    return () => {
      navigator.serviceWorker.removeEventListener(
        "controllerchange",
        handleControllerChange,
      );
    };
  }, [signedIn]);
}
