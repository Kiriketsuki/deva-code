import { T, useGT } from "gt-react";
import { CheckIcon, SmartphoneIcon } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

import { useNowSecond } from "../../hooks/useNowSecond";
import { Button } from "../ui/button";
import { cn } from "../../lib/utils";
import { SettingsSearchTarget } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

type Ready = {
  readonly kind: "ready";
  readonly sameNetwork: boolean;
  readonly review: ReactNode;
  readonly created: {
    readonly id: string;
    readonly expiresAt: number;
    readonly link: ReactNode;
    readonly refreshAddress: (() => void) | null;
    readonly onDone: () => void;
  } | null;
};

export type PhonePairingStep =
  | { readonly kind: "notice"; readonly message: string }
  | { readonly kind: "retry"; readonly message: string; readonly retry: () => void }
  | {
      readonly kind: "enable";
      readonly failed: boolean;
      readonly enable: (guide: HTMLElement | null) => void;
    }
  | Ready;

function GuideRow({
  current,
  message,
  action,
  children,
}: {
  readonly current?: 1 | 2 | 3;
  readonly message: string;
  readonly action?: ReactNode;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { title } = searchableSetting("connect-phone");
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <SmartphoneIcon aria-hidden className="size-4 shrink-0" />
          {title}
        </h3>
        {current ? (
          <ol
            aria-label={gt`Phone pairing steps`}
            className="grid w-full grid-cols-3 gap-1.5 text-xs sm:flex sm:w-auto sm:flex-wrap sm:items-center sm:gap-x-3"
          >
            {[gt`Network`, gt`Permissions`, gt`Scan code`].map((name, index) => (
              <li
                key={name}
                aria-current={index + 1 === current ? "step" : undefined}
                className="flex min-w-0 flex-col items-center gap-1.5 text-center wrap-anywhere text-muted-foreground aria-[current=step]:font-medium aria-[current=step]:text-foreground sm:flex-row"
              >
                <span
                  aria-hidden
                  className={cn(
                    "flex size-5 shrink-0 items-center justify-center rounded-full border border-border text-2xs",
                    index + 1 === current && "border-primary bg-primary text-primary-foreground",
                  )}
                >
                  {index + 1 < current ? <CheckIcon className="size-3" /> : index + 1}
                </span>
                {name}
              </li>
            ))}
          </ol>
        ) : null}
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-5 gap-y-3">
        <p
          className="min-w-0 flex-1 basis-80 text-pretty text-sm leading-5 text-muted-foreground"
          role="status"
        >
          {message}
        </p>
        {action}
      </div>
      {children}
    </>
  );
}

function PhoneLink({
  created,
  review,
  hasDisplayedLink,
}: {
  readonly created: NonNullable<Ready["created"]>;
  readonly review: ReactNode;
  readonly hasDisplayedLink: boolean;
}) {
  const gt = useGT();
  const now = useNowSecond();
  const done = (
    <Button size="sm" variant="outline" onClick={created.onDone}>
      <T>Done</T>
    </Button>
  );
  if (created.expiresAt <= now) {
    return (
      <GuideRow
        current={2}
        message={gt`This link has expired. If your phone still needs access, review permissions and create another link.`}
        action={review}
      />
    );
  }
  if (!created.link) {
    return (
      <GuideRow
        message={
          hasDisplayedLink
            ? gt`This link is no longer active. Check Authorized clients to see if your phone connected.`
            : gt`Waiting for the pairing link. You can also check for it under Authorized clients.`
        }
        action={done}
      />
    );
  }
  return (
    <GuideRow
      current={3}
      message={gt`On your phone, open Add environment in Deva Code. Tap Scan QR code if needed. Scan this code, check the address, then tap the checkmark.`}
    >
      {created.link}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-3">
        <p className="min-w-0 flex-1 basis-64 text-xs text-muted-foreground">
          <T>If you cannot scan, paste the full link in Address. Keep the link private.</T>
        </p>
        {created.refreshAddress ? (
          <Button size="sm-multiline" variant="ghost" onClick={created.refreshAddress}>
            <T>Refresh address</T>
          </Button>
        ) : null}
        {done}
      </div>
    </GuideRow>
  );
}

export function PhonePairingGuide({ step }: { readonly step: PhonePairingStep }) {
  const searchableSetting = useSearchableSetting();
  const { id, title } = searchableSetting("connect-phone");
  const focusAfterAction = useRef<HTMLDivElement | null>(null);
  const created = step.kind === "ready" ? step.created : null;
  const [shownId, setShownId] = useState<string | null>(null);
  if (created?.link && shownId !== created.id) setShownId(created.id);
  const stage = created ? (created.link ? "link" : "missing") : step.kind;

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- Restore DOM focus when the next pairing step removes the button that held it.
  useLayoutEffect(() => {
    if (stage === "notice") return;
    const target = focusAfterAction.current;
    focusAfterAction.current = null;
    if (target?.isConnected && target.ownerDocument.activeElement === target.ownerDocument.body) {
      target.focus();
    }
  }, [stage]);

  return (
    <SettingsSearchTarget
      id={id}
      role="group"
      aria-label={title}
      className="rounded-xl bg-primary/5 px-3 py-4 sm:px-4"
      onClickCapture={(event) => {
        if (event.target instanceof Element && event.target.closest("button")) {
          focusAfterAction.current = event.currentTarget;
        }
      }}
    >
      <PairingStep step={step} hasDisplayedLink={shownId === created?.id} />
    </SettingsSearchTarget>
  );
}

function PairingStep({
  step,
  hasDisplayedLink,
}: {
  readonly step: PhonePairingStep;
  readonly hasDisplayedLink: boolean;
}) {
  const gt = useGT();
  switch (step.kind) {
    case "notice":
      return <GuideRow message={step.message} />;
    case "retry":
      return (
        <GuideRow
          message={step.message}
          action={
            <Button size="sm-multiline" variant="outline" onClick={step.retry}>
              <T>Check again</T>
            </Button>
          }
        />
      );
    case "enable":
      return (
        <GuideRow
          current={1}
          message={
            step.failed
              ? gt`Network access is still off. Check the error under Network access and try again.`
              : gt`Join the same trusted Wi-Fi on both devices. Turn on Network access, then create a link. You can skip tunnels and relays.`
          }
          action={
            <Button
              size="sm-multiline"
              onClick={(event) =>
                step.enable(event.currentTarget.closest<HTMLElement>("#connect-phone"))
              }
            >
              <T>Turn on Network access</T>
            </Button>
          }
        />
      );
    case "ready":
      return step.created ? (
        <PhoneLink
          created={step.created}
          review={step.review}
          hasDisplayedLink={hasDisplayedLink}
        />
      ) : (
        <GuideRow
          current={2}
          message={
            step.sameNetwork
              ? gt`Network access is on. Join the same trusted Wi-Fi, review permissions, then select Create link. Scan the QR code in Add environment on your phone.`
              : gt`Your phone must be able to reach this computer. Review permissions, then select Create link. Scan the QR code in Add environment on your phone.`
          }
          action={step.review}
        />
      );
  }
}
