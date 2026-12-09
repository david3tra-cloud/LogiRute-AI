import type {
  DecaCsvPreview,
} from "./decaCsvService";
import type {
  DeCA,
  EmpresaHabitual,
  TransportistaHabitual,
} from "./types";
import { normalizeRecipientText } from "./destinatariosService";

export type DeCACsvIdentityRole = "cargador" | "transportista";
export type DeCACsvIdentityStatus =
  | "resolved"
  | "ambiguous"
  | "missing"
  | "incomplete"
  | "contradictory"
  | "needs_selection";

export type DeCACsvIdentityProfile = EmpresaHabitual | TransportistaHabitual;

export type DeCACsvIdentityGroup = {
  key: string;
  role: DeCACsvIdentityRole;
  name: string;
  nif: string;
  profileId: string;
  rowNumbers: number[];
  candidates: DeCACsvIdentityProfile[];
  selectableCandidates: DeCACsvIdentityProfile[];
  profile?: DeCACsvIdentityProfile;
  status: DeCACsvIdentityStatus;
};

const normalizeIdentifier = (value: string) =>
  value.trim().toLocaleUpperCase("es-ES").replace(/\s+/g, "");

export const isCompleteDeCACsvIdentityProfile = (
  profile: DeCACsvIdentityProfile,
) =>
  Boolean(
    profile.nombre.trim() &&
      profile.nif.trim() &&
      profile.direccion.trim() &&
      profile.ciudad.trim() &&
      profile.codigoPostal.trim(),
  );

export const decaCsvIdentityProfileSnapshotKey = (
  role: DeCACsvIdentityRole,
  profileId: string,
) => JSON.stringify([role, profileId]);

const profileMatchesGroup = (
  profile: DeCACsvIdentityProfile,
  group: Pick<DeCACsvIdentityGroup, "name" | "nif" | "profileId">,
) => {
  if (
    group.profileId &&
    profile.id.trim() !== group.profileId
  ) {
    return false;
  }
  if (
    group.nif &&
    normalizeIdentifier(profile.nif) !== normalizeIdentifier(group.nif)
  ) {
    return false;
  }
  return (
    !group.name ||
    normalizeRecipientText(profile.nombre) === normalizeRecipientText(group.name)
  );
};

const profilesMatchSnapshot = (
  expected: DeCACsvIdentityProfile,
  actual: DeCACsvIdentityProfile,
  role: DeCACsvIdentityRole,
) => {
  const normalizeText = (value: string | undefined) => (value ?? "").trim();
  const sameTextFields = [
    "direccion",
    "ciudad",
    "codigoPostal",
    "provincia",
    "pais",
    "telefono",
    "email",
    "notas",
  ] as const;
  return (
    normalizeRecipientText(expected.nombre) ===
      normalizeRecipientText(actual.nombre) &&
    normalizeIdentifier(expected.nif) === normalizeIdentifier(actual.nif) &&
    sameTextFields.every(
      (field) =>
        normalizeText(expected[field]) === normalizeText(actual[field]),
    ) &&
    (role !== "cargador" ||
      normalizeText((expected as EmpresaHabitual).contacto) ===
        normalizeText((actual as EmpresaHabitual).contacto))
  );
};

export type DeCACsvIdentityProfileFetchers = {
  cargador: (id: string) => Promise<EmpresaHabitual | null>;
  transportista: (id: string) => Promise<TransportistaHabitual | null>;
};

export const revalidateDeCACsvIdentityGroups = async (
  groups: DeCACsvIdentityGroup[],
  snapshots: Record<string, DeCACsvIdentityProfile>,
  fetchers: DeCACsvIdentityProfileFetchers,
): Promise<string[]> => {
  const selectedGroups = groups.filter(
    (group) => group.status === "resolved" && group.profile,
  );
  const uniqueProfiles = new Map<
    string,
    { role: DeCACsvIdentityRole; id: string }
  >();
  for (const group of selectedGroups) {
    const profile = group.profile!;
    const key = decaCsvIdentityProfileSnapshotKey(group.role, profile.id);
    if (!uniqueProfiles.has(key)) {
      uniqueProfiles.set(key, { role: group.role, id: profile.id });
    }
  }

  const currentProfiles = new Map<
    string,
    DeCACsvIdentityProfile | null
  >();
  await Promise.all(
    [...uniqueProfiles].map(async ([key, { role, id }]) => {
      const current =
        role === "cargador"
          ? await fetchers.cargador(id)
          : await fetchers.transportista(id);
      currentProfiles.set(key, current);
    }),
  );

  return selectedGroups.flatMap((group) => {
    const expected = group.profile!;
    const key = decaCsvIdentityProfileSnapshotKey(group.role, expected.id);
    const baseline = snapshots[key] ?? expected;
    const current = currentProfiles.get(key);
    const label =
      group.role === "cargador" ? "cargador" : "transportista";
    if (!current) {
      return [
        `La ficha de ${label} "${group.name || expected.nombre}" ya no está activa o disponible. Revisa la ficha y vuelve a resolver el grupo (filas ${group.rowNumbers.join(", ")}).`,
      ];
    }
    if (
      !isCompleteDeCACsvIdentityProfile(current) ||
      !profileMatchesGroup(current, group) ||
      !profilesMatchSnapshot(baseline, current, group.role)
    ) {
      return [
        `La ficha de ${label} "${group.name || expected.nombre}" cambió o está incompleta desde la previsualización. Revisa la ficha y vuelve a resolver el grupo (filas ${group.rowNumbers.join(", ")}).`,
      ];
    }
    return [];
  });
};

export const resolveDeCACsvIdentityGroups = (
  preview: DecaCsvPreview,
  companies: EmpresaHabitual[],
  transportistas: TransportistaHabitual[],
  choices: Record<string, string> = {},
): DeCACsvIdentityGroup[] => {
  const grouped = new Map<
    string,
    Omit<DeCACsvIdentityGroup, "candidates" | "selectableCandidates" | "profile" | "status">
  >();

  for (const row of preview.rows) {
    if (!row.deca || row.reason) continue;
    const identities = [
      {
        role: "cargador" as const,
        name: row.deca.cargador,
        nif: row.deca.cargadorNif ?? "",
        profileId: row.deca.cargadorId ?? "",
      },
      {
        role: "transportista" as const,
        name: row.deca.transportista,
        nif: row.deca.transportistaNif ?? "",
        profileId: row.deca.transportistaId ?? "",
      },
    ];

    for (const identity of identities) {
      const key = JSON.stringify([
        identity.role,
        normalizeRecipientText(identity.name),
        normalizeIdentifier(identity.nif),
        identity.profileId.trim(),
      ]);
      const existing = grouped.get(key);
      if (existing) {
        existing.rowNumbers.push(row.rowNumber);
      } else {
        grouped.set(key, {
          key,
          role: identity.role,
          name: identity.name,
          nif: identity.nif,
          profileId: identity.profileId.trim(),
          rowNumbers: [row.rowNumber],
        });
      }
    }
  }

  return [...grouped.values()].map((group) => {
    const allProfiles: DeCACsvIdentityProfile[] =
      group.role === "cargador" ? companies : transportistas;
    const profiles = allProfiles.filter((profile) =>
      profileMatchesGroup(profile, group),
    );
    const hasIdentity = Boolean(group.profileId || group.nif || group.name);
    const hasAnyIdentifierMatch = allProfiles.some((profile) => {
      const idMatches =
        !group.profileId || profile.id.trim() === group.profileId;
      const nifMatches =
        !group.nif ||
        normalizeIdentifier(profile.nif) === normalizeIdentifier(group.nif);
      const nameMatches =
        !group.name ||
        normalizeRecipientText(profile.nombre) ===
          normalizeRecipientText(group.name);
      return (
        (group.profileId && idMatches) ||
        (group.nif && nifMatches) ||
        (group.name && nameMatches)
      );
    });
    const selectableCandidates = profiles.filter(
      isCompleteDeCACsvIdentityProfile,
    );
    const chosenId = choices[group.key];
    const chosen = selectableCandidates.find((profile) => profile.id === chosenId);

    let status: DeCACsvIdentityStatus;
    let profile: DeCACsvIdentityProfile | undefined;
    if (!hasIdentity) {
      status = chosen ? "resolved" : "needs_selection";
      profile = chosen;
    } else if (chosen) {
      status = "resolved";
      profile = chosen;
    } else if (profiles.length === 0) {
      status =
        hasIdentity && hasAnyIdentifierMatch ? "contradictory" : "missing";
    } else if (profiles.length > 1) {
      status = "ambiguous";
    } else if (!isCompleteDeCACsvIdentityProfile(profiles[0])) {
      status = "incomplete";
    } else {
      status = "resolved";
      profile = profiles[0];
    }

    return {
      ...group,
      candidates: profiles,
      selectableCandidates,
      profile,
      status,
    };
  });
};

export const resolveDeCACsvRows = (
  preview: DecaCsvPreview,
  groups: DeCACsvIdentityGroup[],
): DeCA[] => {
  const byKey = new Map(groups.map((group) => [group.key, group]));
  return preview.rows.flatMap((row) => {
    if (!row.deca || row.reason) return [];
    const cargadorKey = JSON.stringify([
      "cargador",
      normalizeRecipientText(row.deca.cargador),
      normalizeIdentifier(row.deca.cargadorNif ?? ""),
      (row.deca.cargadorId ?? "").trim(),
    ]);
    const transportistaKey = JSON.stringify([
      "transportista",
      normalizeRecipientText(row.deca.transportista),
      normalizeIdentifier(row.deca.transportistaNif ?? ""),
      (row.deca.transportistaId ?? "").trim(),
    ]);
    const cargadorGroup = byKey.get(cargadorKey);
    const transportistaGroup = byKey.get(transportistaKey);
    const cargador =
      cargadorGroup?.status === "resolved"
        ? cargadorGroup.profile
        : undefined;
    const transportista =
      transportistaGroup?.status === "resolved"
        ? transportistaGroup.profile
        : undefined;
    if (
      !cargador ||
      cargadorGroup?.role !== "cargador" ||
      !transportista ||
      transportistaGroup?.role !== "transportista"
    ) {
      return [];
    }

    const resolvedCargador = cargador as EmpresaHabitual;
    const resolvedTransportista = transportista as TransportistaHabitual;
    return [
      {
        ...row.deca,
        cargador: resolvedCargador.nombre,
        cargadorId: resolvedCargador.id,
        cargadorNif: resolvedCargador.nif,
        transportista: resolvedTransportista.nombre,
        transportistaId: resolvedTransportista.id,
        transportistaNif: resolvedTransportista.nif,
        transportistaDireccion: resolvedTransportista.direccion,
        transportistaCiudad: resolvedTransportista.ciudad,
        transportistaCodigoPostal: resolvedTransportista.codigoPostal,
        transportistaProvincia: resolvedTransportista.provincia,
        transportistaPais: resolvedTransportista.pais,
        transportistaTelefono: resolvedTransportista.telefono,
        transportistaEmail: resolvedTransportista.email,
        transportistaNotas: resolvedTransportista.notas,
      },
    ];
  });
};
