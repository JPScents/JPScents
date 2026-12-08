"use client";

import Link from "next/link";
import { useState, useTransition } from "react";

import { formatNairaFromMinor } from "@/shared/utils/format-naira";

import {
  getDeliveryRatesAdmin,
  saveDeliveryRateAdmin,
} from "../actions/manage-delivery-rates.admin.action";
import { MAX_CHECKOUT_MINOR } from "../constants/checkout-money";
import { nigeriaStates } from "../constants/nigeria-locations";
import type { DeliveryRateChange, DeliveryRates } from "../types/delivery-rate.types";
import { effectiveDeliveryFee } from "../utils/delivery-fee";

const input = "min-h-11 w-full border bg-jp-admin-surface px-3 text-sm";
const button = "min-h-11 border px-4 text-sm font-semibold disabled:opacity-45";

function labelFee(amount: number | null) {
  return amount === null ? "Unavailable" : formatNairaFromMinor(amount);
}

function readAmount(value: string) {
  return /^\d+$/.test(value) && Number(value) <= MAX_CHECKOUT_MINOR ? Number(value) : null;
}

function GroupEditor({
  rates,
  save,
  pending,
}: {
  rates: DeliveryRates;
  save: (change: DeliveryRateChange) => void;
  pending: boolean;
}) {
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [fee, setFee] = useState("");
  const selected = rates.groups.find((group) => group.id === id);
  const feeMinor = readAmount(fee);
  const members = rates.states.filter((rate) => rate.groupId === id);
  const changedStates =
    selected && feeMinor !== null && feeMinor !== selected.feeMinor
      ? members.filter((rate) => rate.overrideMinor === null)
      : [];
  return (
    <form
      className="space-y-3 border p-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (feeMinor !== null) {
          save({ kind: "group", id: id || null, name, feeMinor });
        }
      }}
    >
      <h2 className="font-display text-3xl">Rate groups</h2>
      <label className="grid gap-1 text-sm font-semibold">
        Group
        <select
          value={id}
          className={input}
          onChange={(event) => {
            const group = rates.groups.find((item) => item.id === event.target.value);
            setId(group?.id ?? "");
            setName(group?.name ?? "");
            setFee(group ? String(group.feeMinor) : "");
          }}
        >
          <option value="">New group</option>
          {rates.groups.map((group) => (
            <option key={group.id} value={group.id}>
              {group.name}
            </option>
          ))}
        </select>
      </label>
      <label className="grid gap-1 text-sm font-semibold">
        Group name
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          className={input}
          maxLength={80}
          required
        />
      </label>
      <label className="grid gap-1 text-sm font-semibold">
        Group rate in kobo
        <input
          value={fee}
          onChange={(event) => setFee(event.target.value)}
          className={input}
          inputMode="numeric"
          min={0}
          max={MAX_CHECKOUT_MINOR}
          step={1}
          type="number"
          required
        />
      </label>
      <div aria-live="polite" className="text-sm">
        {selected && changedStates.length ? (
          <p>
            {changedStates.map((rate) => rate.state).join(", ")} will change from{" "}
            {labelFee(selected.feeMinor)} to {labelFee(feeMinor)}. State overrides stay in effect.
          </p>
        ) : (
          <p>No destination fees will change with this group edit.</p>
        )}
        {selected && members.length ? (
          <p className="mt-2">
            Move its {members.length} assigned destinations before deleting this group.
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        <button className={button} disabled={pending || !name.trim() || feeMinor === null}>
          Save group
        </button>
        {selected ? (
          <button
            className={button}
            disabled={pending || members.length > 0}
            type="button"
            onClick={() => save({ kind: "delete", id: selected.id })}
          >
            Delete group
          </button>
        ) : null}
      </div>
    </form>
  );
}

function DestinationEditor({
  rates,
  save,
  pending,
}: {
  rates: DeliveryRates;
  save: (change: DeliveryRateChange) => void;
  pending: boolean;
}) {
  const [state, setState] = useState("");
  const [groupId, setGroupId] = useState("");
  const [override, setOverride] = useState("");
  const current = rates.states.find((item) => item.state === state);
  const currentGroup = rates.groups.find((group) => group.id === current?.groupId);
  const nextGroup = rates.groups.find((group) => group.id === groupId);
  const overrideMinor = readAmount(override);
  const nextFee = effectiveDeliveryFee(overrideMinor, nextGroup?.feeMinor);
  const valid = Boolean(state) && (override === "" || overrideMinor !== null);
  return (
    <form
      className="space-y-3 border p-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) {
          save({ kind: "state", state, groupId: groupId || null, overrideMinor });
        }
      }}
    >
      <h2 className="font-display text-3xl">Destination rate</h2>
      <div className="grid gap-1 text-sm font-semibold">
        <label htmlFor="rate-destination">Destination</label>
        <select
          id="rate-destination"
          value={state}
          className={input}
          required
          onChange={(event) => {
            const name = event.target.value;
            const rate = rates.states.find((item) => item.state === name);
            setState(name);
            setGroupId(rate?.groupId ?? "");
            setOverride(rate?.overrideMinor == null ? "" : String(rate.overrideMinor));
          }}
        >
          <option value="">Choose a state or FCT</option>
          {nigeriaStates.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </div>
      <div className="grid gap-1 text-sm font-semibold">
        <label htmlFor="destination-rate-group">Assigned group</label>
        <select
          id="destination-rate-group"
          value={groupId}
          onChange={(event) => setGroupId(event.target.value)}
          className={input}
        >
          <option value="">No group</option>
          {rates.groups.map((group) => (
            <option key={group.id} value={group.id}>
              {group.name}
            </option>
          ))}
        </select>
      </div>
      <label className="grid gap-1 text-sm font-semibold">
        State override in kobo
        <input
          value={override}
          onChange={(event) => setOverride(event.target.value)}
          className={input}
          type="number"
          min={0}
          max={MAX_CHECKOUT_MINOR}
          step={1}
          inputMode="numeric"
          aria-describedby="override-hint"
        />
      </label>
      <p className="text-xs text-jp-text-secondary" id="override-hint">
        Enter 0 for free delivery. Clear the override to use the group rate.
      </p>
      {valid ? (
        <div aria-live="polite" className="text-sm">
          <p>
            {state} will move from {currentGroup?.name ?? "no group"} to{" "}
            {nextGroup?.name ?? "no group"}.
          </p>
          <p>
            Effective fee{" "}
            {labelFee(effectiveDeliveryFee(current?.overrideMinor, currentGroup?.feeMinor))} →{" "}
            {labelFee(nextFee)}
          </p>
        </div>
      ) : null}
      <button className={button} disabled={pending || !valid}>
        Save destination
      </button>
    </form>
  );
}

export function DeliveryRatesAdmin({ initial }: { initial: DeliveryRates }) {
  const [rates, setRates] = useState(initial);
  const [pending, start] = useTransition();
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>();
  function save(change: DeliveryRateChange) {
    start(async () => {
      try {
        const result = await saveDeliveryRateAdmin(change, rates.version);
        if ("rates" in result && result.rates) {
          setRates(result.rates);
          setFeedback({ text: "Delivery rates saved." });
        } else {
          setFeedback({ text: result.error ?? "Could not save delivery rates.", error: true });
        }
      } catch {
        setFeedback({
          text: "Could not save delivery rates. Reload them and try again.",
          error: true,
        });
      }
    });
  }

  function reload() {
    start(async () => {
      try {
        const result = await getDeliveryRatesAdmin();
        if ("rates" in result && result.rates) {
          setRates(result.rates);
          setFeedback({ text: "Delivery rates refreshed." });
          return;
        }
      } catch {
        // A refresh cannot change saved rates.
      }
      setFeedback({ text: "Could not reload delivery rates.", error: true });
    });
  }

  return (
    <section className="space-y-5">
      <Link href="/admin/orders" className="text-sm">
        ← Orders
      </Link>
      <h1 className="font-display text-5xl">Delivery rates</h1>
      <div className="flex flex-wrap items-center gap-4">
        <button type="button" className={button} onClick={reload} disabled={pending}>
          Reload rates
        </button>
        <p
          className={feedback?.error ? "text-sm text-destructive" : "text-sm"}
          role={feedback?.error ? "alert" : "status"}
        >
          {feedback?.text}
        </p>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <GroupEditor key={`group-${rates.version}`} rates={rates} save={save} pending={pending} />
        <DestinationEditor
          key={`destination-${rates.version}`}
          rates={rates}
          save={save}
          pending={pending}
        />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Saved delivery rates by destination</caption>
          <thead className="border-b">
            <tr>
              <th className="p-3">Destination</th>
              <th className="p-3">Group</th>
              <th className="p-3">Override</th>
              <th className="p-3">Effective fee</th>
            </tr>
          </thead>
          <tbody>
            {nigeriaStates.map((state) => {
              const rate = rates.states.find((item) => item.state === state);
              const group = rates.groups.find((item) => item.id === rate?.groupId);
              return (
                <tr key={state} className="border-b">
                  <th scope="row" className="p-3">
                    {state}
                  </th>
                  <td className="p-3">{group?.name ?? "No group"}</td>
                  <td className="p-3">
                    {rate?.overrideMinor != null ? labelFee(rate.overrideMinor) : "None"}
                  </td>
                  <td className="p-3">
                    {labelFee(effectiveDeliveryFee(rate?.overrideMinor, group?.feeMinor))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
