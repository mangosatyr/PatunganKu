(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.PatunganKu = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const STORAGE_KEY = "patunganku_state_v1";
  const MIN_PARTICIPANTS = 2;

  function todayISO() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function createId(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function createDefaultState() {
    return {
      billTitle: "",
      billDate: todayISO(),
      participants: [
        { id: "p_1", name: "Orang 1" },
        { id: "p_2", name: "Orang 2" },
      ],
      items: [],
      charges: {
        taxValue: 0,
        taxUnit: "percent", // 'percent' | 'nominal'
        serviceValue: 0,
        serviceUnit: "percent",
        discountValue: 0,
        discountUnit: "nominal",
        deliveryFee: 0,
        appFee: 0,
        feeSplitMode: "equal", // 'equal' | 'proportional'
      },
      payment: {
        payerName: "",
        channel: "",
        accountNumber: "",
        note: "",
      },
      summaryFormat: "detailed", // 'detailed' | 'compact'
    };
  }

  function createSampleState() {
    return {
      billTitle: "Makan Siang RM Sederhana",
      billDate: todayISO(),
      participants: [
        { id: "p_1", name: "Budi" },
        { id: "p_2", name: "Sari" },
        { id: "p_3", name: "Dimas" },
      ],
      items: [
        {
          id: "i_1",
          name: "Rendang Sapi",
          unitPrice: 32000,
          qty: 2,
          assigneeIds: ["p_1", "p_3"],
        },
        {
          id: "i_2",
          name: "Ayam Pop",
          unitPrice: 28000,
          qty: 1,
          assigneeIds: ["p_2"],
        },
        {
          id: "i_3",
          name: "Nasi Putih",
          unitPrice: 8000,
          qty: 3,
          assigneeIds: ["p_1", "p_2", "p_3"],
        },
        {
          id: "i_4",
          name: "Perkedel Kentang (Sharing)",
          unitPrice: 7000,
          qty: 2,
          assigneeIds: ["p_1", "p_2"],
        },
        {
          id: "i_5",
          name: "Es Teh Manis",
          unitPrice: 6000,
          qty: 3,
          assigneeIds: ["p_1", "p_2", "p_3"],
        },
      ],
      charges: {
        taxValue: 10,
        taxUnit: "percent",
        serviceValue: 5,
        serviceUnit: "percent",
        discountValue: 15000,
        discountUnit: "nominal",
        deliveryFee: 12000,
        appFee: 3000,
        feeSplitMode: "equal",
      },
      payment: {
        payerName: "Budi Santoso",
        channel: "BCA",
        accountNumber: "5420192831",
        note: "Transfer sesuai nominal ya, makasih!",
      },
      summaryFormat: "detailed",
    };
  }

  function sanitizeNumber(value, min = 0) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < min) return min;
    return n;
  }

  function sanitizeInt(value, min = 0) {
    return Math.round(sanitizeNumber(value, min));
  }

  /**
   * Distributes an integer `totalAmount` across items proportional to `weights`
   * using the Largest Remainder (Hamilton) method so the sum of integer shares
   * equals `totalAmount` exactly.
   */
  function allocateIntegerShares(totalAmount, weights) {
    const count = weights.length;
    if (count === 0) return [];
    const target = Math.round(totalAmount);
    if (target === 0) return new Array(count).fill(0);

    const totalWeight = weights.reduce((acc, w) => acc + Math.max(0, w), 0);
    if (totalWeight <= 0) return new Array(count).fill(0);

    const shares = new Array(count).fill(0);
    const remainders = [];
    let allocated = 0;

    for (let i = 0; i < count; i++) {
      const exact = (target * Math.max(0, weights[i])) / totalWeight;
      const floored = Math.floor(exact);
      shares[i] = floored;
      allocated += floored;
      remainders.push({ index: i, remainder: exact - floored, weight: weights[i] });
    }

    let remaining = target - allocated;
    remainders.sort((a, b) => {
      if (Math.abs(b.remainder - a.remainder) > 1e-12) {
        return b.remainder - a.remainder;
      }
      return b.weight - a.weight;
    });

    for (let i = 0; i < remaining; i++) {
      const idx = remainders[i % count].index;
      shares[idx] += 1;
    }

    return shares;
  }

  function formatRupiah(amount, withNegativePrefix = false) {
    const rounded = Math.round(Number(amount) || 0);
    const abs = Math.abs(rounded);
    const formatted = abs.toLocaleString("id-ID");
    if (rounded < 0 || (withNegativePrefix && rounded > 0)) {
      return `-Rp ${formatted}`;
    }
    return `Rp ${formatted}`;
  }

  function formatDateID(isoDate) {
    if (!isoDate) return "";
    const parts = isoDate.split("-");
    if (parts.length !== 3) return isoDate;
    const months = [
      "Jan", "Feb", "Mar", "Apr", "Mei", "Jun",
      "Jul", "Agu", "Sep", "Okt", "Nov", "Des",
    ];
    const year = parts[0];
    const monthIdx = parseInt(parts[1], 10) - 1;
    const day = parseInt(parts[2], 10);
    if (!months[monthIdx] || Number.isNaN(day)) return isoDate;
    return `${day} ${months[monthIdx]} ${year}`;
  }

  /**
   * Pure split-bill calculation engine.
   * Ensures exact integer Rupiah reconciliation between per-person totals and grand total.
   */
  function calculateBill(state) {
    const participants = Array.isArray(state.participants) ? state.participants : [];
    const participantIds = new Set(participants.map((p) => p.id));
    const items = Array.isArray(state.items) ? state.items : [];
    const charges = state.charges || {};

    const personMap = new Map();
    participants.forEach((p) => {
      personMap.set(p.id, {
        participant: p,
        itemEntries: [],
        rawSubtotal: 0,
        subtotal: 0,
        ratio: 0,
        taxShare: 0,
        serviceShare: 0,
        feeShare: 0,
        discountShare: 0,
        total: 0,
      });
    });

    const unassignedItems = [];
    let assignedSubtotal = 0;

    // 1. Allocate each item equally among its selected assignees (exact integer shares)
    items.forEach((item) => {
      const unitPrice = sanitizeInt(item.unitPrice, 0);
      const qty = Math.max(1, sanitizeInt(item.qty, 1));
      const itemTotal = unitPrice * qty;
      const validAssignees = (item.assigneeIds || []).filter((id) => participantIds.has(id));

      if (validAssignees.length === 0) {
        unassignedItems.push({ ...item, itemTotal });
        return;
      }

      assignedSubtotal += itemTotal;
      const equalWeights = validAssignees.map(() => 1);
      const integerShares = allocateIntegerShares(itemTotal, equalWeights);

      validAssignees.forEach((pid, idx) => {
        const entry = personMap.get(pid);
        const shareAmount = integerShares[idx];
        entry.rawSubtotal += itemTotal / validAssignees.length;
        entry.subtotal += shareAmount;
        entry.itemEntries.push({
          itemId: item.id,
          name: item.name,
          qty,
          unitPrice,
          itemTotal,
          sharedCount: validAssignees.length,
          shareAmount,
        });
      });
    });

    // 2. Compute total charges & discount based on assignedSubtotal
    const taxValue = sanitizeNumber(charges.taxValue, 0);
    const taxAmount =
      charges.taxUnit === "percent"
        ? Math.round(assignedSubtotal * (taxValue / 100))
        : Math.round(taxValue);

    const serviceValue = sanitizeNumber(charges.serviceValue, 0);
    const serviceAmount =
      charges.serviceUnit === "percent"
        ? Math.round(assignedSubtotal * (serviceValue / 100))
        : Math.round(serviceValue);

    const deliveryFee = sanitizeInt(charges.deliveryFee, 0);
    const appFee = sanitizeInt(charges.appFee, 0);
    const totalFees = deliveryFee + appFee;

    const discountValue = sanitizeNumber(charges.discountValue, 0);
    const rawDiscount =
      charges.discountUnit === "percent"
        ? Math.round(assignedSubtotal * (discountValue / 100))
        : Math.round(discountValue);

    const preDiscountTotal = assignedSubtotal + taxAmount + serviceAmount + totalFees;
    const discountCapped = rawDiscount > preDiscountTotal;
    const discountAmount = Math.min(rawDiscount, preDiscountTotal);
    const grandTotal = preDiscountTotal - discountAmount;

    // 3. Allocate tax, service, fees, and discount across participants
    const personList = participants.map((p) => personMap.get(p.id));
    const spendingWeights = personList.map((entry) => entry.subtotal);

    const taxShares = allocateIntegerShares(taxAmount, spendingWeights);
    const serviceShares = allocateIntegerShares(serviceAmount, spendingWeights);

    // Ongkir & app fee: either equal among active buyers (or all if nobody has items yet) or proportional
    const hasAnySpend = assignedSubtotal > 0;
    const feeWeights =
      charges.feeSplitMode === "proportional"
        ? spendingWeights
        : personList.map((entry) => (hasAnySpend ? (entry.subtotal > 0 ? 1 : 0) : 1));
    const feeShares = allocateIntegerShares(totalFees, feeWeights);

    // Discount proportional to spending ratio, capped so no individual total goes negative
    const maxPersonBeforeDiscount = personList.map(
      (entry, idx) => entry.subtotal + taxShares[idx] + serviceShares[idx] + feeShares[idx]
    );
    let discountShares = allocateIntegerShares(discountAmount, spendingWeights);

    // Guard against any individual going negative when discount > subtotal (rare promo edge case)
    let excessDiscount = 0;
    discountShares = discountShares.map((disc, idx) => {
      if (disc > maxPersonBeforeDiscount[idx]) {
        excessDiscount += disc - maxPersonBeforeDiscount[idx];
        return maxPersonBeforeDiscount[idx];
      }
      return disc;
    });
    if (excessDiscount > 0) {
      const remainingHeadroom = maxPersonBeforeDiscount.map(
        (cap, idx) => Math.max(0, cap - discountShares[idx])
      );
      const extraAlloc = allocateIntegerShares(excessDiscount, remainingHeadroom);
      discountShares = discountShares.map((disc, idx) => disc + extraAlloc[idx]);
    }

    personList.forEach((entry, idx) => {
      entry.ratio = assignedSubtotal > 0 ? entry.subtotal / assignedSubtotal : 0;
      entry.taxShare = taxShares[idx];
      entry.serviceShare = serviceShares[idx];
      entry.feeShare = feeShares[idx];
      entry.discountShare = discountShares[idx];
      entry.total =
        entry.subtotal +
        entry.taxShare +
        entry.serviceShare +
        entry.feeShare -
        entry.discountShare;
    });

    const sumOfPersonTotals = personList.reduce((acc, p) => acc + p.total, 0);

    return {
      assignedSubtotal,
      taxAmount,
      serviceAmount,
      deliveryFee,
      appFee,
      totalFees,
      discountAmount,
      discountCapped,
      grandTotal,
      sumOfPersonTotals,
      isReconciled: sumOfPersonTotals === grandTotal,
      unassignedItems,
      personBreakdowns: personList,
    };
  }

  function generateChatSummary(state, calc) {
    const title = (state.billTitle || "").trim() || "Patungan Tagihan";
    const dateStr = formatDateID(state.billDate);
    const isCompact = state.summaryFormat === "compact";
    const lines = [];

    lines.push("🧾 *PATUNGANKU - RINCIAN TAGIHAN*");
    lines.push(`📌 *${title}*${dateStr ? ` (${dateStr})` : ""}`);
    lines.push("");

    if (calc.unassignedItems.length > 0) {
      lines.push(`⚠️ _Catatan: ${calc.unassignedItems.length} item belum ada pemesan._`);
      lines.push("");
    }

    lines.push("👥 *Rincian Per Orang:*");

    calc.personBreakdowns.forEach((p, idx) => {
      const header = `${idx + 1}. *${p.participant.name}* — *${formatRupiah(p.total)}*`;
      lines.push(header);

      if (!isCompact) {
        if (p.itemEntries.length === 0) {
          lines.push("   • _Belum ada item_");
        } else {
          p.itemEntries.forEach((item) => {
            const qtyLabel = item.qty > 1 ? ` (${item.qty}x)` : "";
            const shareLabel = item.sharedCount > 1 ? ` [patungan ${item.sharedCount} org]` : "";
            lines.push(`   • ${item.name}${qtyLabel}${shareLabel}: ${formatRupiah(item.shareAmount)}`);
          });
        }

        if (p.taxShare > 0) lines.push(`   • Pajak: ${formatRupiah(p.taxShare)}`);
        if (p.serviceShare > 0) lines.push(`   • Service charge: ${formatRupiah(p.serviceShare)}`);
        if (p.feeShare > 0) {
          const modeTxt = state.charges.feeSplitMode === "equal" ? "bagi rata" : "proporsional";
          lines.push(`   • Ongkir & biaya apk (${modeTxt}): ${formatRupiah(p.feeShare)}`);
        }
        if (p.discountShare > 0) lines.push(`   • Diskon: ${formatRupiah(p.discountShare, true)}`);
      }
    });

    lines.push("");
    lines.push("────────────────────");
    lines.push(`Subtotal Menu: ${formatRupiah(calc.assignedSubtotal)}`);
    if (calc.taxAmount > 0) lines.push(`Pajak: ${formatRupiah(calc.taxAmount)}`);
    if (calc.serviceAmount > 0) lines.push(`Service Charge: ${formatRupiah(calc.serviceAmount)}`);
    if (calc.totalFees > 0) {
      const feeLabel = state.charges.feeSplitMode === "equal" ? "Bagi Rata" : "Proporsional";
      lines.push(`Ongkir & Biaya Aplikasi (${feeLabel}): ${formatRupiah(calc.totalFees)}`);
    }
    if (calc.discountAmount > 0) lines.push(`Diskon: ${formatRupiah(calc.discountAmount, true)}`);
    lines.push(`💰 *TOTAL TAGIHAN: ${formatRupiah(calc.grandTotal)}*`);

    const pay = state.payment || {};
    const hasPaymentInfo =
      (pay.payerName || "").trim() ||
      (pay.channel || "").trim() ||
      (pay.accountNumber || "").trim();

    if (hasPaymentInfo) {
      lines.push("");
      lines.push("💳 *Transfer Pembayaran ke:*");
      const channelPart = pay.channel ? ` (${pay.channel.trim()})` : "";
      const accountPart = pay.accountNumber ? ` - ${pay.accountNumber.trim()}` : "";
      const namePart = (pay.payerName || "").trim() || "Pembayar";
      lines.push(`${namePart}${channelPart}${accountPart}`);
      if ((pay.note || "").trim()) {
        lines.push(`_${pay.note.trim()}_`);
      }
    }

    return lines.join("\n");
  }

  // ---- Browser DOM Controller ----
  if (typeof document !== "undefined") {
    const els = {};

    function loadState() {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return createDefaultState();
        const parsed = JSON.parse(raw);
        const def = createDefaultState();

        const participants =
          Array.isArray(parsed.participants) && parsed.participants.length >= MIN_PARTICIPANTS
            ? parsed.participants.map((p, idx) => ({
                id: String(p.id || createId("p")),
                name: String(p.name || `Orang ${idx + 1}`).trim() || `Orang ${idx + 1}`,
              }))
            : def.participants;

        const items = Array.isArray(parsed.items)
          ? parsed.items.map((item) => ({
              id: String(item.id || createId("i")),
              name: String(item.name || "Menu"),
              unitPrice: sanitizeInt(item.unitPrice, 0),
              qty: Math.max(1, sanitizeInt(item.qty, 1)),
              assigneeIds: Array.isArray(item.assigneeIds) ? item.assigneeIds.map(String) : [],
            }))
          : [];

        return {
          billTitle: String(parsed.billTitle || ""),
          billDate: String(parsed.billDate || def.billDate),
          participants,
          items,
          charges: { ...def.charges, ...(parsed.charges || {}) },
          payment: { ...def.payment, ...(parsed.payment || {}) },
          summaryFormat: parsed.summaryFormat === "compact" ? "compact" : "detailed",
        };
      } catch (err) {
        return createDefaultState();
      }
    }

    let state = loadState();
    let selectedAssigneeIds = new Set(state.participants.map((p) => p.id));
    let toastTimer = null;

    function saveState() {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        if (els.saveStatus) {
          const now = new Date();
          const hh = String(now.getHours()).padStart(2, "0");
          const mm = String(now.getMinutes()).padStart(2, "0");
          els.saveStatus.innerHTML = `<span class="save-dot"></span> Tersimpan ${hh}:${mm}`;
        }
      } catch (err) {
        if (els.saveStatus) {
          els.saveStatus.textContent = "Penyimpanan lokal penuh/diblokir";
        }
      }
    }

    function showToast(msg) {
      if (!els.toast) return;
      els.toast.textContent = msg;
      els.toast.hidden = false;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        els.toast.hidden = true;
      }, 2600);
    }

    function cacheElements() {
      const ids = [
        "saveStatus", "loadSampleBtn", "resetBillBtn",
        "billTitle", "billDate", "addParticipantForm", "participantNameInput",
        "participantError", "participantsList", "participantCountBadge",
        "itemCountBadge", "itemForm", "editingItemId", "itemName", "itemPrice",
        "itemQty", "itemLiveSubtotal", "selectAllAssigneesBtn", "clearAssigneesBtn",
        "assigneeCheckboxes", "itemFormError", "itemSubmitBtn", "cancelEditBtn",
        "itemsEmptyState", "itemsList",
        "taxValue", "taxComputedPreview", "serviceValue", "serviceComputedPreview",
        "discountValue", "discountComputedPreview", "deliveryFee", "appFee",
        "feeSplitDesc", "feeComputedPreview",
        "payerName", "payerChannel", "payerAccount", "payerNote",
        "grandTotalDisplay", "receiptBillTitlePreview", "unassignedWarning",
        "unassignedCountText", "discountCapWarning",
        "summarySubtotal", "summaryTax", "summaryService", "summaryFees",
        "summaryFeeModeTag", "summaryDiscount",
        "reconciliationBadge", "personBreakdowns",
        "paymentCardPreview", "paymentPreviewContent",
        "chatSummaryText", "copySummaryBtn", "copyBtnLabel", "toast",
      ];
      ids.forEach((id) => {
        els[id] = document.getElementById(id);
      });
    }

    function syncInputsFromState() {
      els.billTitle.value = state.billTitle;
      els.billDate.value = state.billDate;

      els.taxValue.value = state.charges.taxValue || "";
      els.serviceValue.value = state.charges.serviceValue || "";
      els.discountValue.value = state.charges.discountValue || "";
      els.deliveryFee.value = state.charges.deliveryFee || "";
      els.appFee.value = state.charges.appFee || "";

      els.payerName.value = state.payment.payerName;
      els.payerChannel.value = state.payment.channel;
      els.payerAccount.value = state.payment.accountNumber;
      els.payerNote.value = state.payment.note;

      document.querySelectorAll(".unit-btn").forEach((btn) => {
        const target = btn.dataset.target;
        const unit = btn.dataset.unit;
        const activeUnit = state.charges[`${target}Unit`];
        btn.classList.toggle("active", unit === activeUnit);
      });

      document.querySelectorAll(".mode-btn").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.feeMode === state.charges.feeSplitMode);
      });

      document.querySelectorAll(".summary-format-btn").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.format === state.summaryFormat);
      });
    }

    function renderParticipants() {
      const list = els.participantsList;
      list.innerHTML = "";
      const canDelete = state.participants.length > MIN_PARTICIPANTS;
      els.participantCountBadge.textContent = `${state.participants.length} orang`;

      state.participants.forEach((p) => {
        const chip = document.createElement("div");
        chip.className = "participant-chip";

        const avatar = document.createElement("span");
        avatar.className = "participant-avatar";
        avatar.textContent = p.name.charAt(0).toUpperCase();

        const nameSpan = document.createElement("span");
        nameSpan.textContent = p.name;

        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "chip-icon-btn";
        editBtn.title = `Ubah nama ${p.name}`;
        editBtn.setAttribute("aria-label", `Ubah nama ${p.name}`);
        editBtn.innerHTML =
          '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
        editBtn.addEventListener("click", () => renameParticipant(p.id));

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "chip-icon-btn delete";
        delBtn.disabled = !canDelete;
        delBtn.title = canDelete
          ? `Hapus ${p.name}`
          : `Minimal ${MIN_PARTICIPANTS} peserta untuk patungan`;
        delBtn.setAttribute("aria-label", delBtn.title);
        delBtn.innerHTML =
          '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
        delBtn.addEventListener("click", () => removeParticipant(p.id));

        chip.append(avatar, nameSpan, editBtn, delBtn);
        list.appendChild(chip);
      });
    }

    function renderAssigneeCheckboxes() {
      const container = els.assigneeCheckboxes;
      container.innerHTML = "";
      const validIds = new Set(state.participants.map((p) => p.id));
      selectedAssigneeIds = new Set([...selectedAssigneeIds].filter((id) => validIds.has(id)));

      state.participants.forEach((p) => {
        const label = document.createElement("label");
        const checked = selectedAssigneeIds.has(p.id);
        label.className = `assignee-chip${checked ? " selected" : ""}`;

        const input = document.createElement("input");
        input.type = "checkbox";
        input.value = p.id;
        input.checked = checked;
        input.addEventListener("change", () => {
          if (input.checked) {
            selectedAssigneeIds.add(p.id);
          } else {
            selectedAssigneeIds.delete(p.id);
          }
          label.classList.toggle("selected", input.checked);
          els.itemFormError.hidden = true;
        });

        const text = document.createElement("span");
        text.textContent = p.name;

        label.append(input, text);
        container.appendChild(label);
      });
    }

    function renderItemsList() {
      const participantById = new Map(state.participants.map((p) => [p.id, p]));
      els.itemCountBadge.textContent = `${state.items.length} item`;
      els.itemsEmptyState.hidden = state.items.length > 0;
      els.itemsList.innerHTML = "";

      state.items.forEach((item) => {
        const validAssignees = item.assigneeIds
          .map((id) => participantById.get(id))
          .filter(Boolean);
        const isUnassigned = validAssignees.length === 0;
        const itemTotal = sanitizeInt(item.unitPrice, 0) * Math.max(1, sanitizeInt(item.qty, 1));

        const li = document.createElement("li");
        li.className = `item-row${isUnassigned ? " unassigned" : ""}`;

        const main = document.createElement("div");
        main.className = "item-main";

        const titleLine = document.createElement("div");
        titleLine.className = "item-title-line";
        const nameEl = document.createElement("span");
        nameEl.className = "item-name";
        nameEl.textContent = item.name;
        const qpEl = document.createElement("span");
        qpEl.className = "item-qty-price tabular";
        qpEl.textContent = `${item.qty} × ${formatRupiah(item.unitPrice)}`;
        titleLine.append(nameEl, qpEl);

        const assigneesDiv = document.createElement("div");
        assigneesDiv.className = "item-assignees";
        if (isUnassigned) {
          const warnPill = document.createElement("span");
          warnPill.className = "mini-pill warn";
          warnPill.textContent = "Belum ada pemesan — klik Edit";
          assigneesDiv.appendChild(warnPill);
        } else {
          validAssignees.forEach((person) => {
            const pill = document.createElement("span");
            pill.className = "mini-pill";
            pill.textContent = person.name;
            assigneesDiv.appendChild(pill);
          });
        }

        main.append(titleLine, assigneesDiv);

        const right = document.createElement("div");
        right.className = "item-right";
        const totalEl = document.createElement("div");
        totalEl.className = "item-total-amount tabular";
        totalEl.textContent = formatRupiah(itemTotal);

        const actions = document.createElement("div");
        actions.className = "item-row-actions";

        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "tiny-btn";
        editBtn.textContent = "Edit";
        editBtn.addEventListener("click", () => startEditItem(item.id));

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "tiny-btn danger";
        delBtn.textContent = "Hapus";
        delBtn.addEventListener("click", () => deleteItem(item.id));

        actions.append(editBtn, delBtn);
        right.append(totalEl, actions);

        li.append(main, right);
        els.itemsList.appendChild(li);
      });
    }

    function renderSummaryAndBreakdowns() {
      const calc = calculateBill(state);

      // Charge previews
      els.taxComputedPreview.textContent = formatRupiah(calc.taxAmount);
      els.serviceComputedPreview.textContent = formatRupiah(calc.serviceAmount);
      els.discountComputedPreview.textContent =
        calc.discountAmount > 0 ? formatRupiah(calc.discountAmount, true) : "Rp 0";
      els.feeComputedPreview.textContent = formatRupiah(calc.totalFees);
      els.feeSplitDesc.textContent =
        state.charges.feeSplitMode === "equal"
          ? "Dibagi rata ke peserta yang memesan item"
          : "Dibagi proporsional sesuai rasio belanja";

      // Receipt Card
      els.grandTotalDisplay.textContent = formatRupiah(calc.grandTotal);
      els.receiptBillTitlePreview.textContent = (state.billTitle || "").trim() || "Struk Patungan";
      els.summarySubtotal.textContent = formatRupiah(calc.assignedSubtotal);
      els.summaryTax.textContent = formatRupiah(calc.taxAmount);
      els.summaryService.textContent = formatRupiah(calc.serviceAmount);
      els.summaryFees.textContent = formatRupiah(calc.totalFees);
      els.summaryFeeModeTag.textContent =
        state.charges.feeSplitMode === "equal" ? "Bagi Rata" : "Proporsional";
      els.summaryDiscount.textContent =
        calc.discountAmount > 0 ? formatRupiah(calc.discountAmount, true) : "Rp 0";

      els.unassignedWarning.hidden = calc.unassignedItems.length === 0;
      els.unassignedCountText.textContent = String(calc.unassignedItems.length);
      els.discountCapWarning.hidden = !calc.discountCapped;

      els.reconciliationBadge.hidden = calc.grandTotal === 0 || !calc.isReconciled;

      // Per-person cards
      els.personBreakdowns.innerHTML = "";
      calc.personBreakdowns.forEach((p) => {
        const card = document.createElement("div");
        card.className = "person-card";

        const header = document.createElement("div");
        header.className = "person-card-header";

        const identity = document.createElement("div");
        identity.className = "person-identity";

        const avatar = document.createElement("span");
        avatar.className = "participant-avatar";
        avatar.textContent = p.participant.name.charAt(0).toUpperCase();

        const nameWrap = document.createElement("div");
        const nameEl = document.createElement("div");
        nameEl.className = "person-name";
        nameEl.textContent = p.participant.name;

        const ratioEl = document.createElement("div");
        ratioEl.className = "person-ratio tabular";
        const pct = (p.ratio * 100).toFixed(1).replace(".0", "");
        ratioEl.textContent = `Rasio belanja ${pct}%`;

        nameWrap.append(nameEl, ratioEl);
        identity.append(avatar, nameWrap);

        const totalEl = document.createElement("div");
        totalEl.className = "person-total tabular";
        totalEl.textContent = formatRupiah(p.total);

        header.append(identity, totalEl);
        card.appendChild(header);

        if (p.itemEntries.length === 0 && p.feeShare === 0) {
          const emptyNote = document.createElement("p");
          emptyNote.className = "person-empty-note";
          emptyNote.textContent = "Belum ada pesanan yang dipilih untuk peserta ini.";
          card.appendChild(emptyNote);
        } else {
          if (p.itemEntries.length > 0) {
            const ul = document.createElement("ul");
            ul.className = "person-items-list";
            p.itemEntries.forEach((entry) => {
              const li = document.createElement("li");
              li.className = "person-detail-row";
              const leftSpan = document.createElement("span");
              const qtyPart = entry.qty > 1 ? ` (${entry.qty}x)` : "";
              const sharePart = entry.sharedCount > 1 ? ` · bagi ${entry.sharedCount}` : "";
              leftSpan.textContent = `${entry.name}${qtyPart}${sharePart}`;
              const rightSpan = document.createElement("span");
              rightSpan.className = "tabular";
              rightSpan.textContent = formatRupiah(entry.shareAmount);
              li.append(leftSpan, rightSpan);
              ul.appendChild(li);
            });
            card.appendChild(ul);
          }

          const hasExtraLines =
            p.taxShare > 0 || p.serviceShare > 0 || p.feeShare > 0 || p.discountShare > 0;
          if (hasExtraLines) {
            const feesDiv = document.createElement("div");
            feesDiv.className = "person-fees-summary";
            const addFeeRow = (label, amount, isNeg = false) => {
              if (amount <= 0) return;
              const row = document.createElement("div");
              row.className = "person-detail-row";
              const l = document.createElement("span");
              l.textContent = label;
              const r = document.createElement("span");
              r.className = `tabular${isNeg ? " discount-text" : ""}`;
              r.textContent = formatRupiah(amount, isNeg);
              row.append(l, r);
              feesDiv.appendChild(row);
            };
            addFeeRow("Pajak (proporsional)", p.taxShare);
            addFeeRow("Service charge (proporsional)", p.serviceShare);
            addFeeRow(
              `Ongkir & biaya apk (${state.charges.feeSplitMode === "equal" ? "bagi rata" : "proporsional"})`,
              p.feeShare
            );
            addFeeRow("Diskon (proporsional)", p.discountShare, true);
            card.appendChild(feesDiv);
          }
        }

        els.personBreakdowns.appendChild(card);
      });

      // Payment preview
      const pay = state.payment;
      const hasPay =
        pay.payerName.trim() || pay.channel.trim() || pay.accountNumber.trim() || pay.note.trim();
      els.paymentCardPreview.hidden = !hasPay;
      if (hasPay) {
        const mainText = [
          pay.payerName.trim(),
          pay.channel.trim() ? `(${pay.channel.trim()})` : "",
          pay.accountNumber.trim() ? `— ${pay.accountNumber.trim()}` : "",
        ]
          .filter(Boolean)
          .join(" ");
        els.paymentPreviewContent.innerHTML = "";
        const line1 = document.createElement("div");
        line1.textContent = mainText || "Info Pembayar";
        els.paymentPreviewContent.appendChild(line1);
        if (pay.note.trim()) {
          const line2 = document.createElement("div");
          line2.className = "payment-preview-note";
          line2.textContent = pay.note.trim();
          els.paymentPreviewContent.appendChild(line2);
        }
      }

      // Chat summary
      els.chatSummaryText.value = generateChatSummary(state, calc);
    }

    function updateAll(persist = true) {
      if (persist) saveState();
      renderParticipants();
      renderAssigneeCheckboxes();
      renderItemsList();
      renderSummaryAndBreakdowns();
    }

    function updateItemLiveSubtotal() {
      const price = sanitizeInt(els.itemPrice.value, 0);
      const qty = Math.max(1, sanitizeInt(els.itemQty.value || 1, 1));
      els.itemLiveSubtotal.textContent = formatRupiah(price * qty);
    }

    // ---- Actions ----
    function addParticipant(rawName) {
      const name = rawName.trim();
      if (!name) {
        els.participantError.textContent = "Nama teman tidak boleh kosong.";
        els.participantError.hidden = false;
        return;
      }
      const duplicate = state.participants.some(
        (p) => p.name.toLowerCase() === name.toLowerCase()
      );
      if (duplicate) {
        els.participantError.textContent = `"${name}" sudah ada dalam daftar peserta.`;
        els.participantError.hidden = false;
        return;
      }

      els.participantError.hidden = true;
      const newParticipant = { id: createId("p"), name };
      state.participants.push(newParticipant);
      selectedAssigneeIds.add(newParticipant.id);
      els.participantNameInput.value = "";
      updateAll();
      showToast(`${name} ditambahkan ke patungan`);
    }

    function renameParticipant(id) {
      const target = state.participants.find((p) => p.id === id);
      if (!target) return;
      const next = window.prompt("Ubah nama peserta:", target.name);
      if (next === null) return;
      const trimmed = next.trim();
      if (!trimmed) {
        showToast("Nama tidak boleh kosong");
        return;
      }
      const duplicate = state.participants.some(
        (p) => p.id !== id && p.name.toLowerCase() === trimmed.toLowerCase()
      );
      if (duplicate) {
        showToast("Nama tersebut sudah dipakai peserta lain");
        return;
      }
      target.name = trimmed;
      updateAll();
    }

    function removeParticipant(id) {
      if (state.participants.length <= MIN_PARTICIPANTS) {
        showToast(`Minimal ${MIN_PARTICIPANTS} peserta harus ada`);
        return;
      }
      const target = state.participants.find((p) => p.id === id);
      state.participants = state.participants.filter((p) => p.id !== id);
      state.items = state.items.map((item) => ({
        ...item,
        assigneeIds: item.assigneeIds.filter((aid) => aid !== id),
      }));
      selectedAssigneeIds.delete(id);
      updateAll();
      if (target) showToast(`${target.name} dihapus`);
    }

    function resetItemForm() {
      els.editingItemId.value = "";
      els.itemName.value = "";
      els.itemPrice.value = "";
      els.itemQty.value = "1";
      els.itemSubmitBtn.textContent = "+ Tambah Menu";
      els.cancelEditBtn.hidden = true;
      els.itemFormError.hidden = true;
      selectedAssigneeIds = new Set(state.participants.map((p) => p.id));
      renderAssigneeCheckboxes();
      updateItemLiveSubtotal();
    }

    function startEditItem(itemId) {
      const item = state.items.find((i) => i.id === itemId);
      if (!item) return;
      els.editingItemId.value = item.id;
      els.itemName.value = item.name;
      els.itemPrice.value = item.unitPrice;
      els.itemQty.value = item.qty;
      selectedAssigneeIds = new Set(item.assigneeIds);
      renderAssigneeCheckboxes();
      updateItemLiveSubtotal();
      els.itemSubmitBtn.textContent = "Simpan Perubahan";
      els.cancelEditBtn.hidden = false;
      els.itemFormError.hidden = true;
      els.itemName.focus();
    }

    function deleteItem(itemId) {
      state.items = state.items.filter((i) => i.id !== itemId);
      if (els.editingItemId.value === itemId) {
        resetItemForm();
      }
      updateAll();
      showToast("Menu dihapus");
    }

    function handleItemSubmit(e) {
      e.preventDefault();
      const name = els.itemName.value.trim();
      const priceRaw = els.itemPrice.value;
      const unitPrice = Number(priceRaw);
      const qty = Math.floor(Number(els.itemQty.value));
      const assignees = [...selectedAssigneeIds];

      if (!name) {
        els.itemFormError.textContent = "Masukkan nama menu atau barang.";
        els.itemFormError.hidden = false;
        els.itemName.focus();
        return;
      }
      if (priceRaw === "" || !Number.isFinite(unitPrice) || unitPrice < 0) {
        els.itemFormError.textContent = "Masukkan harga satuan yang valid (minimal Rp 0).";
        els.itemFormError.hidden = false;
        els.itemPrice.focus();
        return;
      }
      if (!Number.isFinite(qty) || qty < 1) {
        els.itemFormError.textContent = "Jumlah pesanan minimal 1.";
        els.itemFormError.hidden = false;
        els.itemQty.focus();
        return;
      }
      if (assignees.length === 0) {
        els.itemFormError.textContent = "Pilih minimal 1 peserta yang memesan menu ini.";
        els.itemFormError.hidden = false;
        return;
      }

      const editingId = els.editingItemId.value;
      const itemData = {
        id: editingId || createId("i"),
        name,
        unitPrice: Math.round(unitPrice),
        qty,
        assigneeIds: assignees,
      };

      if (editingId) {
        state.items = state.items.map((item) => (item.id === editingId ? itemData : item));
        showToast("Perubahan menu disimpan");
      } else {
        state.items.push(itemData);
        showToast(`"${name}" ditambahkan`);
      }

      resetItemForm();
      updateAll();
      els.itemName.focus();
    }

    async function copySummaryToClipboard() {
      const text = els.chatSummaryText.value;
      if (!text) return;

      let copied = false;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        try {
          await navigator.clipboard.writeText(text);
          copied = true;
        } catch (err) {
          copied = false;
        }
      }

      if (!copied) {
        els.chatSummaryText.focus();
        els.chatSummaryText.select();
        try {
          copied = document.execCommand("copy");
        } catch (err) {
          copied = false;
        }
      }

      if (copied) {
        const original = els.copyBtnLabel.textContent;
        els.copyBtnLabel.textContent = "Tersalin ke Clipboard!";
        showToast("Ringkasan berhasil disalin — siap tempel ke grup chat!");
        setTimeout(() => {
          els.copyBtnLabel.textContent = original;
        }, 2000);
      } else {
        showToast("Gagal menyalin otomatis. Silakan salin manual dari kotak teks.");
      }
    }

    function bindEvents() {
      els.billTitle.addEventListener("input", () => {
        state.billTitle = els.billTitle.value;
        saveState();
        renderSummaryAndBreakdowns();
      });

      els.billDate.addEventListener("change", () => {
        state.billDate = els.billDate.value;
        saveState();
        renderSummaryAndBreakdowns();
      });

      els.addParticipantForm.addEventListener("submit", (e) => {
        e.preventDefault();
        addParticipant(els.participantNameInput.value);
      });

      els.participantNameInput.addEventListener("input", () => {
        els.participantError.hidden = true;
      });

      els.itemPrice.addEventListener("input", updateItemLiveSubtotal);
      els.itemQty.addEventListener("input", updateItemLiveSubtotal);

      els.selectAllAssigneesBtn.addEventListener("click", () => {
        selectedAssigneeIds = new Set(state.participants.map((p) => p.id));
        renderAssigneeCheckboxes();
        els.itemFormError.hidden = true;
      });

      els.clearAssigneesBtn.addEventListener("click", () => {
        selectedAssigneeIds.clear();
        renderAssigneeCheckboxes();
      });

      els.itemForm.addEventListener("submit", handleItemSubmit);
      els.cancelEditBtn.addEventListener("click", resetItemForm);

      // Charges & fees
      const bindChargeInput = (el, key, isInt = false) => {
        el.addEventListener("input", () => {
          const val = isInt ? sanitizeInt(el.value, 0) : sanitizeNumber(el.value, 0);
          state.charges[key] = el.value === "" ? 0 : val;
          saveState();
          renderSummaryAndBreakdowns();
        });
      };

      bindChargeInput(els.taxValue, "taxValue");
      bindChargeInput(els.serviceValue, "serviceValue");
      bindChargeInput(els.discountValue, "discountValue");
      bindChargeInput(els.deliveryFee, "deliveryFee", true);
      bindChargeInput(els.appFee, "appFee", true);

      document.querySelectorAll(".unit-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const target = btn.dataset.target;
          const unit = btn.dataset.unit;
          state.charges[`${target}Unit`] = unit;
          document
            .querySelectorAll(`.unit-btn[data-target="${target}"]`)
            .forEach((b) => b.classList.toggle("active", b === btn));
          saveState();
          renderSummaryAndBreakdowns();
        });
      });

      document.querySelectorAll(".mode-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.charges.feeSplitMode = btn.dataset.feeMode;
          document
            .querySelectorAll(".mode-btn")
            .forEach((b) => b.classList.toggle("active", b === btn));
          saveState();
          renderSummaryAndBreakdowns();
        });
      });

      document.querySelectorAll(".summary-format-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.summaryFormat = btn.dataset.format;
          document
            .querySelectorAll(".summary-format-btn")
            .forEach((b) => b.classList.toggle("active", b === btn));
          saveState();
          renderSummaryAndBreakdowns();
        });
      });

      // Payment info
      const bindPayInput = (el, key) => {
        el.addEventListener("input", () => {
          state.payment[key] = el.value;
          saveState();
          renderSummaryAndBreakdowns();
        });
      };
      bindPayInput(els.payerName, "payerName");
      bindPayInput(els.payerChannel, "channel");
      bindPayInput(els.payerAccount, "accountNumber");
      bindPayInput(els.payerNote, "note");

      els.copySummaryBtn.addEventListener("click", copySummaryToClipboard);

      els.loadSampleBtn.addEventListener("click", () => {
        state = createSampleState();
        resetItemForm();
        syncInputsFromState();
        updateAll();
        showToast("Contoh data struk dimuat");
      });

      els.resetBillBtn.addEventListener("click", () => {
        if (!window.confirm("Reset seluruh data struk saat ini dan mulai struk baru?")) {
          return;
        }
        state = createDefaultState();
        resetItemForm();
        syncInputsFromState();
        updateAll();
        showToast("Struk baru siap diisi");
      });
    }

    function init() {
      cacheElements();
      syncInputsFromState();
      bindEvents();
      updateItemLiveSubtotal();
      updateAll(false);
      saveState();
    }

    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", init);
    } else {
      init();
    }
  }

  return {
    STORAGE_KEY,
    MIN_PARTICIPANTS,
    createDefaultState,
    createSampleState,
    allocateIntegerShares,
    calculateBill,
    generateChatSummary,
    formatRupiah,
  };
});
