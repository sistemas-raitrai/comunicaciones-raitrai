import {
  PORTAL_CONFIG
} from "./config.js";

const $ = (id) =>
  document.getElementById(id);

const LECTOR_COORD_TOKEN = "raitrai_lector_coordinacion";

const state = {
  coordinacion: false,
  codigoGrupoLeido: "",
  sessionToken: "",
  activeGroup: null,

  groupPassengerList: [],
  lastGroupResponse: null,

  reading: false,

  modo: "",

  pendingNfcCode: "",

  ubicacion: null,
  ubicacionSolicitada: false
};

init();

async function init() {
  const canonical = new URL(PORTAL_CONFIG.portalUrl);
  if (location.origin !== canonical.origin) {
    location.replace(new URL(location.pathname + location.search, canonical.origin).href);
    return;
  }
  bindEvents();

  comprobarNfc();

  /*
    Primero detectamos si la página fue abierta
    directamente por una pulsera NFC.
  */

  capturarNfcDesdeUrl();

  if (new URLSearchParams(location.search).has("coordinacion") || sessionStorage.getItem(LECTOR_COORD_TOKEN)) {
    await iniciarModoCoordinacion();
    return;
  }

  const codigoPendiente =
    state.pendingNfcCode ||
    sessionStorage.getItem(
      PORTAL_CONFIG.pendingNfcKey
    ) ||
    "";

  const token =
    String(
      localStorage.getItem(
        PORTAL_CONFIG.sessionTokenKey
      ) ||
      ""
    ).trim();

  /*
    =========================================================
    CAMINO RÁPIDO NFC
    =========================================================

    Si tenemos:

      - una pulsera pendiente
      - una sesión guardada

    NO hacemos primero estadoSesion.
    NO esperamos ubicación.

    Consultamos inmediatamente la pulsera.

    consultarPulsera ya valida el sessionToken
    en el backend.
  */

  if (
    codigoPendiente &&
    token
  ) {
    state.sessionToken =
      token;

    restaurarGrupoDesdeLocalStorage();

    if (
      state.activeGroup
    ) {
      abrirLector();
    } else {
      $("loadingPanel")
        ?.classList
        .add("hidden");
    }

    await procesarNfcPendiente();

    /*
      Lo secundario ocurre después.

      No bloquea la visualización
      de la ficha médica.
    */

    void recuperarUbicacionSilenciosa();

    return;
  }

  /*
    Entrada normal al portal.
  */

  await restaurarSesion();
}

async function iniciarModoCoordinacion() {
  state.coordinacion = true;
  $("btnIrAsistencia").classList.add("hidden");
  state.sessionToken = sessionStorage.getItem(LECTOR_COORD_TOKEN) || "";
  try {
    if (!state.sessionToken) {
      state.sessionToken = await recibirAccesoCoordinacion();
      sessionStorage.setItem(LECTOR_COORD_TOKEN, state.sessionToken);
    }
    await callApiSession("estadoLectorCoordinacion", {});
    state.activeGroup = { nombre: "Coordinación General" };
    state.modo = "ficha_medica";
    abrirLector();
    await procesarNfcPendiente();
  } catch (error) {
    sessionStorage.removeItem(LECTOR_COORD_TOKEN);
    mostrarLogin();
    $("loginPanel").classList.add("hidden");
    $("loadingPanel").classList.remove("hidden");
    $("loadingPanel").textContent = error.message || "Abre el lector desde Coordinación General.";
  }
}

function recibirAccesoCoordinacion() {
  return new Promise((resolve, reject) => {
    if (!window.opener) return reject(new Error("Abre el lector desde Coordinación General."));
    const canal = new URLSearchParams(location.search).get("coordinacion");
    if (!/^[a-f0-9-]{36}$/.test(canal || "")) {
      return reject(new Error("Abre el lector desde Coordinación General."));
    }
    const limpiar = () => {
      window.removeEventListener("message", recibir);
      clearTimeout(temporizador);
    };
    const recibir = (event) => {
      const datos = event.data;
      if (event.source !== window.opener || datos?.tipo !== "raitrai-lector-acceso" ||
          datos.canal !== canal || !/^cg_[a-zA-Z0-9_-]{1,2048}[.][a-zA-Z0-9_-]{43}$/.test(datos.token || "")) return;
      limpiar();
      window.opener = null;
      resolve(datos.token);
    };
    const temporizador = setTimeout(() => {
      limpiar();
      reject(new Error("No se recibió el acceso. Abre el lector nuevamente desde Coordinación General."));
    }, 20000);
    window.addEventListener("message", recibir);
    window.opener.postMessage({ tipo: "raitrai-lector-listo", canal }, "*");
  });
}

function restaurarGrupoDesdeLocalStorage() {
  const raw =
    localStorage.getItem(
      PORTAL_CONFIG.activeGroupKey
    );

  if (!raw) {
    return false;
  }

  try {
    const grupo =
      JSON.parse(
        raw
      );

    if (
      !grupo ||
      typeof grupo !==
        "object"
    ) {
      return false;
    }

    state.activeGroup =
      grupo;

    return true;

  } catch (error) {
    console.warn(
      "[lector-pulseras] grupo local inválido",
      error
    );

    return false;
  }
}

function bindEvents() {
  $("btnCerrarGrupo")
    ?.addEventListener(
      "click",
      cerrarSesionGrupo
    );

  $("btnToggleManual")
    ?.addEventListener(
      "click",
      toggleManual
    );

  $("btnBuscarCodigoManual")
    ?.addEventListener(
      "click",
      buscarCodigoManual
    );

  $("codigoManualInput")
    ?.addEventListener(
      "keydown",
      (event) => {
        if (
          event.key ===
          "Enter"
        ) {
          buscarCodigoManual();
        }
      }
    );

  $("resultadoContenido")
    ?.addEventListener(
      "input",
      (event) => {
        if (
          event.target.id ===
          "buscarPasajeroInput"
        ) {
          renderPassengerList(
            event.target.value
          );
        }
      }
    );

  $("resultadoContenido")
    ?.addEventListener(
      "click",
      (event) => {
        const passengerButton =
          event.target.closest(
            "[data-inscription-id]"
          );

        if (!passengerButton) {
          return;
        }

        cargarPasajeroGrupo(
          passengerButton.dataset.inscriptionId
        );
      }
    );

  $("btnVolverNomina")
    ?.addEventListener(
      "click",
      () => {
        if (
          state.lastGroupResponse
        ) {
          renderGroupResult(
            state.lastGroupResponse
          );
        }
      }
    );

  $("btnIngresar")
    ?.addEventListener(
      "click",
      iniciarSesion
    );

  $("idGrupoInput")
    ?.addEventListener(
      "keydown",
      (event) => {
        if (
          event.key ===
          "Enter"
        ) {
          $("numeroNegocioInput")
            ?.focus();
        }
      }
    );

  $("numeroNegocioInput")
    ?.addEventListener(
      "keydown",
      (event) => {
        if (
          event.key ===
          "Enter"
        ) {
          iniciarSesion();
        }
      }
    );

  $("btnModoFicha")
    ?.addEventListener(
      "click",
      activarModoFicha
    );

  $("btnIrAsistencia")
    ?.addEventListener(
      "click",
      irAAsistencia
    );

}

async function iniciarSesion() {
  const idGrupo =
    String(
      $("idGrupoInput")?.value ||
      ""
    )
      .trim()
      .replace(/\D/g, "");

  const numeroNegocio =
    normalizarNumeroNegocio(
      $("numeroNegocioInput")?.value ||
      ""
    );

  if (!idGrupo) {
    setState(
      "loginEstado",
      "Ingresa el ID del grupo.",
      true
    );

    return;
  }

  if (numeroNegocio.length < 4) {
    setState(
      "loginEstado",
      "Ingresa el número de negocio completo.",
      true
    );

    return;
  }

  setDisabled(
    "btnIngresar",
    true
  );

  setState(
    "loginEstado",
    "Validando acceso..."
  );

  try {
    const response =
      await callApiPublic(
        "iniciarSesionV2",
        {
          idGrupo,
          numeroNegocio
        }
      );

    state.sessionToken =
      response.sessionToken;

    state.activeGroup =
      response.grupo;

    localStorage.setItem(
      PORTAL_CONFIG.sessionTokenKey,
      state.sessionToken
    );

    localStorage.setItem(
      PORTAL_CONFIG.activeGroupKey,
      JSON.stringify(
        state.activeGroup
      )
    );

    abrirLector();

    await solicitarUbicacionInicial();

    await restaurarModo();

    await procesarNfcPendiente();
  } catch (error) {
    setState(
      "loginEstado",
      error.message ||
      "ID de grupo o clave incorrectos.",
      true
    );
  } finally {
    setDisabled(
      "btnIngresar",
      false
    );
  }
}

function abrirLector() {
  void cargarDocumentosAsistenciaNfc();
  const group =
    state.activeGroup ||
    {};

  $("grupoActivoTitulo")
    .textContent =
    group.nombre ||
    group.aliasGrupo ||
    group.colegio ||
    `Grupo ${group.idGrupo || ""}`;

  $("grupoActivoDetalle")
    .textContent =
    [
      group.idGrupo
        ? `ID ${group.idGrupo}`
        : "",
      group.colegio,
      group.curso,
      group.destino,
      group.anoViaje
    ]
      .filter(Boolean)
      .join(" · ") ||
    "Acceso autorizado";

  $("loadingPanel")
    ?.classList
    .add("hidden");

  $("loginPanel")
    ?.classList
    .add("hidden");

  $("lectorPanel")
    ?.classList
    .remove("hidden");

  $("resultadoPanel")
    ?.classList
    .add("hidden");

  setState(
    "lectorEstado",
    "Acerca una pulsera para consultar su ficha médica o selecciona Pasar Lista.",
    false,
    true
  );
}

async function restaurarModo() {
  /*
    En la página principal la acción por defecto
    siempre es ficha médica.
  */

  state.modo =
    "ficha_medica";

  localStorage.setItem(
    PORTAL_CONFIG.modeKey,
    "ficha_medica"
  );

  localStorage.removeItem(
    PORTAL_CONFIG.attendanceModeKey
  );

  setState(
    "lectorEstado",
    "Acerca una pulsera para consultar su ficha médica o selecciona Pasar Lista.",
    false,
    true
  );
}

async function restaurarSesion() {
  const token =
    String(
      localStorage.getItem(
        PORTAL_CONFIG.sessionTokenKey
      ) ||
      ""
    ).trim();

  /*
    No existe sesión guardada.

    Aquí sí mostramos login normalmente.
  */

  if (!token) {
    mostrarLogin();

    setState(
      "loginEstado",
      "Ingresa tus datos de acceso."
    );

    return;
  }

  /*
    Existe sesión guardada.
  */

  state.sessionToken =
    token;

  try {
    const response =
      await callApiSession(
        "estadoSesion",
        {}
      );

    state.activeGroup =
      response.grupo;

    abrirLector();

    void recuperarUbicacionSilenciosa();

    await restaurarModo();

    await procesarNfcPendiente();

  } catch (error) {
    console.error(
      "[lector-pulseras] restaurarSesion",
      error
    );

    /*
      Solo si el servidor respondió 401
      consideramos realmente inválida la sesión.

      callApiSession() ya habrá limpiado
      la sesión en ese caso.
    */

    if (
      Number(error?.status) ===
      401
    ) {
      state.sessionToken =
        "";

      state.activeGroup =
        null;

      mostrarLogin();

      setState(
        "loginEstado",
        error.message ||
        "La sesión guardada ya no es válida. Ingresa nuevamente.",
        true
      );

      return;
    }

    /*
      Error de red / servidor / conexión.

      NO eliminamos la sesión guardada.
    */

    restaurarGrupoDesdeLocalStorage();
    if (state.activeGroup) abrirLector();
    else mostrarLogin();

    setState(
      state.activeGroup ? "lectorEstado" : "loginEstado",
      `Tu sesión sigue guardada, pero no fue posible comprobarla en este momento.${
        error?.message
          ? ` Detalle: ${error.message}`
          : ""
      }`,
      true
    );
  }
}

function mostrarLogin() {
  $("documentosAsistenciaNfc")?.replaceChildren();
  $("estadoAsistenciaNfc")?.replaceChildren();
  $("loadingPanel")
    ?.classList
    .add("hidden");

  $("loginPanel")
    ?.classList
    .remove("hidden");

  $("lectorPanel")
    ?.classList
    .add("hidden");

  $("resultadoPanel")
    ?.classList
    .add("hidden");
}

function cerrarSesionGrupo() {
  if (state.coordinacion) {
    limpiarSesion();
    location.replace(location.pathname);
    return;
  }
  limpiarSesion();

  state.groupPassengerList =
    [];

  state.lastGroupResponse =
    null;

  state.ubicacion =
    null;

  $("lectorPanel")
    ?.classList
    .add("hidden");

  $("resultadoPanel")
    ?.classList
    .add("hidden");

  $("loginPanel")
    ?.classList
    .remove("hidden");

  if (
    $("idGrupoInput")
  ) {
    $("idGrupoInput").value =
      "";
  }

  if (
    $("numeroNegocioInput")
  ) {
    $("numeroNegocioInput").value =
      "";
  }

  if (
    $("codigoManualInput")
  ) {
    $("codigoManualInput").value =
      "";
  }

  setState(
    "loginEstado",
    "Ingresa tus datos de acceso."
  );

  window.setTimeout(
    () =>
      $("idGrupoInput")
        ?.focus(),
    100
  );
}

async function leerPulseraNfc() {
  if (
    !state.sessionToken
  ) {
    setState(
      "lectorEstado",
      "La sesión del grupo no está activa.",
      true
    );

    return;
  }

  if (
    !("NDEFReader" in window)
  ) {
    setState(
      "lectorEstado",
      "Web NFC no está disponible. Usa Chrome en Android o prueba escribiendo el código.",
      true
    );

    return;
  }

  if (
    state.reading
  ) {
    return;
  }

  state.reading =
    true;

  setState(
    "lectorEstado",
    "Acerca la pulsera a la parte posterior del teléfono..."
  );

  try {
    const controller =
      new AbortController();

    const ndef =
      new NDEFReader();

    await ndef.scan({
      signal:
        controller.signal
    });

    ndef.addEventListener(
      "readingerror",
      () => {
        setState(
          "lectorEstado",
          "No fue posible leer la pulsera. Inténtalo nuevamente.",
          true
        );
      },
      {
        signal:
          controller.signal
      }
    );

    ndef.addEventListener(
      "reading",
      async (
        event
      ) => {
        const codigo =
          extractNfcCode(
            event.message
          );

        if (!codigo) {
          setState(
            "lectorEstado",
            "La pulsera no contiene un código de texto válido.",
            true
          );

          return;
        }

        controller.abort();

        await consultarCodigo(
          codigo
        );

        state.reading =
          false;

      },
      {
        signal:
          controller.signal
      }
    );
  } catch (error) {
    console.error(
      "[lector-pulseras] NFC",
      error
    );

    state.reading =
      false;

    setState(
      "lectorEstado",
      translateNfcError(
        error
      ),
      true
    );
  }
}

async function buscarCodigoManual() {
  const codigo =
    sanitizeCode(
      $("codigoManualInput")
        ?.value
    );

  if (!codigo) {
    setState(
      "lectorEstado",
      "Escribe un código válido.",
      true
    );

    return;
  }

  await consultarCodigo(
    codigo
  );
}

async function consultarCodigo(
  codigoRaw
) {
  const codigo =
    sanitizeCode(
      codigoRaw
    );

  if (!codigo) {
    return;
  }

  setState(
    "lectorEstado",
    `Consultando ${codigo}...`
  );

  try {
    /*
      =========================================================
      VELOCIDAD
      =========================================================

      Nunca esperamos geolocalización para mostrar
      una ficha médica.

      Si ya tenemos una ubicación reciente,
      la enviamos.

      Si todavía no existe, enviamos null.
    */

    const ubicacion =
      state.ubicacion ||
      null;

    const response =
      await callApiSession(
        "consultarPulsera",
        {
          codigo,

          modo:
            "ficha_medica",

          ubicacion
        }
      );

    /*
      Actualizamos también el grupo en memoria
      aprovechando la propia respuesta.
    */

    if (state.coordinacion) {
      state.codigoGrupoLeido = codigo;
      void cargarDocumentosAsistenciaNfc();
    }

    if (
      response.grupoLector
    ) {
      state.activeGroup =
        response.grupoLector;

      localStorage.setItem(
        PORTAL_CONFIG.activeGroupKey,
        JSON.stringify(
          state.activeGroup
        )
      );
    }

    if (
      response.modalidad ===
      "grupal"
    ) {
      state.lastGroupResponse =
        response;

      state.groupPassengerList =
        Array.isArray(
          response.pasajeros
        )
          ? response.pasajeros
          : [];

      renderGroupResult(
        response
      );

    } else {
      renderIndividualResult(
        response
      );
    }

    setState(
      "lectorEstado",
      "Pulsera identificada correctamente.",
      false,
      true
    );

    navigator.vibrate?.(
      [100, 60, 100]
    );

    /*
      Ahora sí podemos intentar actualizar
      ubicación en segundo plano.

      Esto NO bloquea la ficha.
    */

    void recuperarUbicacionSilenciosa();

  } catch (error) {
    $("resultadoPanel")
      ?.classList
      .add("hidden");

    setState(
      "lectorEstado",
      error.message ||
      "No fue posible consultar la pulsera.",
      true
    );

    navigator.vibrate?.(
      [250, 100, 250]
    );
  }
}

function capturarNfcDesdeUrl() {
  const params = new URLSearchParams(location.search);
  const codigo = sanitizeCode(params.get("nfc") || "");
  if (!codigo) return;
  state.pendingNfcCode = codigo;
  sessionStorage.setItem(PORTAL_CONFIG.pendingNfcKey, codigo);
  history.replaceState({}, document.title, location.pathname);
}

async function procesarNfcPendiente() {
  const codigo = state.pendingNfcCode || sessionStorage.getItem(PORTAL_CONFIG.pendingNfcKey) || "";
  if (!codigo || !state.sessionToken) return;
  const intencion = state.coordinacion ? "ficha_medica" : localStorage.getItem("raitrai_nfc_intencion_v2");
  if (intencion !== "ficha_medica") {
    try {
      const response = await callApiSession("estadoAsistencia", {});
      if (response.asistencia?.estado === "ACTIVA") {
        state.pendingNfcCode = "";
        sessionStorage.removeItem(PORTAL_CONFIG.pendingNfcKey);
        const destino = new URL("asistencia.html", location.href);
        destino.searchParams.set("nfc", codigo);
        location.replace(destino.href);
        return;
      }
      if (intencion === "asistencia") {
        state.pendingNfcCode = "";
        sessionStorage.removeItem(PORTAL_CONFIG.pendingNfcKey);
        location.replace(new URL("asistencia.html", location.href).href);
        return;
      }
    } catch (error) {
      setState("lectorEstado", error.message, true);
      return;
    }
  }
  state.pendingNfcCode = "";
  sessionStorage.removeItem(PORTAL_CONFIG.pendingNfcKey);
  state.modo = "ficha_medica";
  await consultarCodigo(codigo);
}

function renderIndividualResult(
  response
) {
  const passenger =
    response.pasajero ||
    {};

  $("resultadoTipo")
    .textContent =
    "Pulsera individual";

  $("resultadoCodigo")
    .textContent =
    response.codigo ||
    "—";

  $("btnVolverNomina")
    .classList.toggle(
      "hidden",
      !state.lastGroupResponse
    );

  $("resultadoContenido")
    .innerHTML =
    buildPassengerHtml(
      passenger,
      response.grupo ||
      state.activeGroup ||
      {}
    );

  showResult();
}

function renderGroupResult(
  response
) {
  const group =
    response.grupo ||
    state.activeGroup ||
    {};

  $("resultadoTipo")
    .textContent =
    "Pulsera grupal";

  $("resultadoCodigo")
    .textContent =
    response.codigo ||
    "GRUPO";

  $("btnVolverNomina")
    .classList
    .add("hidden");

  $("resultadoContenido")
    .innerHTML = `
      <div class="person-header">
        <h3>
          ${esc(
            group.nombre ||
            group.colegio ||
            "Grupo"
          )}
        </h3>

        <p>
          ${esc(
            [
              group.curso,
              group.destino,
              group.anoViaje
            ]
              .filter(Boolean)
              .join(" · ")
          )}
        </p>

        <div class="status-row">
          <span class="status-pill ok">
            ${state.groupPassengerList.length} pasajero(s)
          </span>
        </div>
      </div>

      <div class="passenger-search">
        <label
          class="field-label"
          for="buscarPasajeroInput"
        >
          Buscar pasajero
        </label>

        <input
          id="buscarPasajeroInput"
          class="portal-input"
          type="search"
          autocomplete="off"
          placeholder="Nombre, apellido o RUT"
        />

        <div
          id="listaPasajeros"
          class="passenger-list"
        ></div>
      </div>
    `;

  renderPassengerList();

  showResult();
}

function renderPassengerList(
  filter = ""
) {
  const container =
    $("listaPasajeros");

  if (!container) {
    return;
  }

  const query =
    normalizeSearch(
      filter
    );

  const rows =
    state.groupPassengerList
      .filter(
        (
          item
        ) => {
          if (!query) {
            return true;
          }

          return normalizeSearch(
            [
              item.nombreCompleto,
              item.documento,
              item.tipo
            ]
              .filter(Boolean)
              .join(" ")
          ).includes(
            query
          );
        }
      )
      .slice(
        0,
        150
      );

  if (!rows.length) {
    container.innerHTML = `
      <div class="empty-box">
        No se encontraron pasajeros.
      </div>
    `;

    return;
  }

  container.innerHTML =
    rows
      .map(
        (
          item
        ) => `
          <button
            class="passenger-row"
            type="button"
            data-inscription-id="${escAttribute(
              item.inscripcionId
            )}"
          >
            <span>
              <strong>
                ${esc(
                  item.nombreCompleto ||
                  "Sin nombre"
                )}
              </strong>

              <span>
                ${esc(
                  [
                    item.documento,
                    item.tipo,
                    item.fichaCompleta
                      ? "Ficha completa"
                      : "Ficha pendiente"
                  ]
                    .filter(Boolean)
                    .join(" · ")
                )}
              </span>
            </span>

            <em>
              Ver ficha
            </em>
          </button>
        `
      )
      .join("");
}

async function cargarPasajeroGrupo(
  inscriptionId
) {
  if (!inscriptionId) {
    return;
  }

  setState(
    "lectorEstado",
    "Cargando ficha del pasajero..."
  );

  try {
    const response =
      await callApiSession(
        "consultarPasajeroGrupo",
        {
          inscripcionId:
            inscriptionId,
    
          codigo:
            state.lastGroupResponse
              ?.codigo ||
            ""
        }
      );

    $("resultadoTipo")
      .textContent =
      "Pasajero del grupo";

    $("resultadoCodigo")
      .textContent =
      state.lastGroupResponse
        ?.codigo ||
      "GRUPO";

    $("btnVolverNomina")
      .classList
      .remove("hidden");

    $("resultadoContenido")
      .innerHTML =
      buildPassengerHtml(
        response.pasajero ||
        {},
        response.grupo ||
        state.activeGroup ||
        {}
      );

    showResult();

    setState(
      "lectorEstado",
      "Ficha cargada correctamente.",
      false,
      true
    );
  } catch (error) {
    setState(
      "lectorEstado",
      error.message ||
      "No fue posible cargar la ficha.",
      true
    );
  }
}

function htmlAsistenciaFichaNfc(asistencia) {
  if (!asistencia) return "";
  if (asistencia.noDisponible) {
    return '<div class="compatibility-box">Asistencia médica no disponible.</div>';
  }
  const etiqueta = asistencia.modalidad === "universal" ? "Código grupal" : "Código individual";
  return `
    <div class="compatibility-box">
      <strong>Asistencia médica</strong>
      <div>Compañía: ${esc(asistencia.compania || "Pendiente de asignación")}</div>
      ${asistencia.modalidad ? `<div>${etiqueta}: ${esc(asistencia.codigo || "Pendiente de asignación")}</div>` : ""}
    </div>`;
}

async function cargarDocumentosAsistenciaNfc() {
  const estado = $("estadoAsistenciaNfc");
  const lista = $("documentosAsistenciaNfc");
  if (!estado || !lista || !state.sessionToken) return;
  const codigoNfc = state.codigoGrupoLeido;
  if (state.coordinacion && !codigoNfc) {
    estado.textContent = "Lee una pulsera para consultar los documentos de su grupo.";
    return;
  }
  const token = state.sessionToken;
  lista.replaceChildren();
  estado.textContent = "Cargando documentos…";
  try {
    const respuesta = await callApiSession("documentosAsistenciaGrupo", { codigoNfc });
    if (state.sessionToken !== token || state.codigoGrupoLeido !== codigoNfc) return;
    estado.textContent = respuesta.compania || (respuesta.documentos.length
      ? "" : "Sin documentos adjuntos.");
    if (respuesta.compania && !respuesta.documentos.length) {
      estado.textContent += " · Sin documentos adjuntos.";
    }
    for (const documento of respuesta.documentos) {
      const fila = document.createElement("li");
      const boton = document.createElement("button");
      boton.type = "button";
      boton.className = "text-button";
      boton.textContent = documento.nombre;
      boton.addEventListener("click", () => abrirDocumentoAsistenciaNfc(documento.archivo, token, codigoNfc));
      fila.append(boton);
      lista.append(fila);
    }
  } catch (error) {
    if (state.sessionToken === token) estado.textContent = "No fue posible cargar los documentos de asistencia.";
  }
}

async function abrirDocumentoAsistenciaNfc(archivo, token, codigoNfc) {
  const estado = $("estadoAsistenciaNfc");
  if (state.sessionToken !== token) return;
  const visor = window.open("about:blank", "_blank");
  if (!visor) {
    estado.textContent = "Permite las ventanas emergentes para abrir el PDF.";
    return;
  }
  visor.opener = null;
  visor.document.body.textContent = "Abriendo PDF…";
  try {
    validateApiUrl();
    const respuesta = await fetch(PORTAL_CONFIG.apiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accion: "abrirPdfAsistenciaGrupo", sessionToken: token, archivo, codigoNfc })
    });
    if (!respuesta.ok) throw new Error("No fue posible abrir el PDF.");
    const blob = await respuesta.blob();
    if (state.sessionToken !== token || visor.closed) {
      visor.close();
      return;
    }
    const url = URL.createObjectURL(new Blob([blob], { type: "application/pdf" }));
    visor.location.replace(url);
    const reloj = window.setInterval(() => {
      if (!visor.closed) return;
      URL.revokeObjectURL(url);
      window.clearInterval(reloj);
    }, 2000);
  } catch (error) {
    visor.close();
    if (state.sessionToken === token) estado.textContent = "No fue posible abrir el PDF.";
  }
}

function buildPassengerHtml(
  passenger,
  group
) {
  const identity =
    passenger.identificacion ||
    {};

  const contact =
    passenger.contactoPrincipal ||
    {};

  const secondaryContact =
    passenger.contactoSecundario ||
    {};

  const emergency =
    passenger.emergencia ||
    {};

  const secondaryEmergency =
    passenger.emergenciaSecundaria ||
    {};

  const health =
    passenger.salud ||
    {};

  const alerts =
    Array.isArray(
      passenger.alertasMedicas
    )
      ? passenger.alertasMedicas
      : [];

  const statusClass =
    passenger.anulado
      ? "danger"
      : passenger.fichaCompleta
        ? "ok"
        : "warn";

  const coordinadores = Array.isArray(passenger.coordinadores)
    ? passenger.coordinadores
    : [passenger.asistenciaMedica?.coordinador].filter(Boolean);

  return `
    ${htmlAsistenciaFichaNfc(passenger.asistenciaMedica)}
    <div class="person-header">
      <h3>
        ${esc(
          identity.nombreCompleto ||
          passenger.nombreCompleto ||
          "Pasajero"
        )}
      </h3>

      <p>
        ${esc(
          [
            passenger.tipo,
            group.nombre ||
            group.colegio,
            group.destino
          ]
            .filter(Boolean)
            .join(" · ")
        )}
      </p>

      ${coordinadores.length ? `
        <p>
          <strong>${coordinadores.length === 1 ? "Coordinador" : "Coordinadores"}:</strong>
          ${esc(coordinadores.join(" y "))}
        </p>
      ` : ""}

      <div class="status-row">
        <span class="status-pill ${statusClass}">
          ${
            passenger.anulado
              ? "Anulado / no viaja"
              : passenger.fichaCompleta
                ? "Ficha médica completa"
                : "Ficha médica pendiente"
          }
        </span>

        ${
          alerts.length
            ? `
              <span class="status-pill danger">
                ${alerts.length} alerta(s)
              </span>
            `
            : `
              <span class="status-pill ok">
                Sin alertas detectadas
              </span>
            `
        }
      </div>
    </div>

    ${
      alerts.length
        ? `
          <div class="alerts-box">
            <h4>
              Alertas médicas
            </h4>

            <ul>
              ${alerts
                .map(
                  (
                    alert
                  ) => `
                    <li>
                      ${esc(alert)}
                    </li>
                  `
                )
                .join("")}
            </ul>
          </div>
        `
        : ""
    }

    ${buildSection(
      "Identificación",
      [
        [
          "Documento",
          identity.documento ||
          passenger.documento
        ],
        [
          "Fecha de nacimiento",
          identity.fechaNacimiento
        ],
        [
          "Edad",
          identity.edad
        ],
        [
          "Género",
          identity.genero
        ],
        [
          "Nacionalidad",
          identity.nacionalidad
        ],
        [
          "Tipo de viajante",
          passenger.tipoViajante
        ]
      ]
    )}

    ${buildSection(
      "Contacto principal",
      [
        [
          "Nombre",
          contact.nombre
        ],
        [
          "Relación",
          contact.relacion
        ],
        [
          "Teléfono",
          contact.telefono
        ],
        [
          "Correo",
          contact.correo
        ]
      ]
    )}

    ${buildSection(
      "Contacto secundario",
      [
        [
          "Nombre",
          secondaryContact.nombre
        ],
        [
          "Relación",
          secondaryContact.relacion
        ],
        [
          "Teléfono",
          secondaryContact.telefono
        ],
        [
          "Correo",
          secondaryContact.correo
        ]
      ]
    )}

    ${buildSection(
      "Contacto de emergencia",
      [
        [
          "Nombre",
          emergency.nombre
        ],
        [
          "Relación",
          emergency.relacion
        ],
        [
          "Teléfono",
          emergency.telefono
        ],
        [
          "Correo",
          emergency.correo
        ]
      ]
    )}

    ${buildSection(
      "Emergencia secundaria",
      [
        [
          "Nombre",
          secondaryEmergency.nombre
        ],
        [
          "Relación",
          secondaryEmergency.relacion
        ],
        [
          "Teléfono",
          secondaryEmergency.telefono
        ]
      ]
    )}

    ${buildMedicalSection(
      health
    )}
  `;
}

function buildMedicalSection(
  health
) {
  const rows = [
    [
      "Grupo sanguíneo",
      health.grupoSanguineo
    ],
    [
      "Discapacidad",
      health.discapacidad
    ],
    [
      "Ayudas técnicas",
      health.ayudasTecnicas
    ],
    [
      "Apoyos de autonomía",
      health.apoyosAutonomia
    ],
    [
      "Neurodivergencia",
      health.neurodivergencia
    ],
    [
      "Factores de sobrecarga",
      health.neuroFactores
    ],
    [
      "Estrategias de regulación",
      health.neuroEstrategias
    ],
    [
      "Apoyos neurodivergencia",
      health.neuroApoyos
    ],
    [
      "Salud mental",
      health.saludMental
    ],
    [
      "Enfermedad de base",
      health.enfermedadBase
    ],
    [
      "Salud general",
      health.saludGeneral
    ],
    [
      "Cirugías previas",
      health.cirugiasPrevias
    ],
    [
      "Emergencias médicas",
      health.emergenciaMedica
    ],
    [
      "Medicamentos",
      health.medicamentos
    ],
    [
      "Medicamentos prohibidos",
      health.medicamentosProhibidos
    ],
    [
      "Alergias",
      health.alergias
    ],
    [
      "Alergias alimentarias",
      health.alergiasAlimentarias
    ],
    [
      "Dieta principal",
      health.dietaPrincipal
    ],
    [
      "Restricciones alimentarias",
      health.dietaRestricciones
    ],
    [
      "Dieta especial",
      health.dieta
    ],
    [
      "Otros antecedentes",
      health.otrosAntecedentes
    ]
  ];

  return buildSection(
    "Ficha médica",
    rows,
    {
      medical:
        true,

      note:
        "Información confidencial para uso operativo durante el viaje."
    }
  );
}

function buildSection(
  title,
  rows,
  options = {}
) {
  const visible =
    rows.filter(
      (
        [
          _,
          value
        ]
      ) =>
        value !== undefined &&
        value !== null &&
        String(
          value
        ).trim() !== ""
    );

  if (!visible.length) {
    return "";
  }

  return `
    <section class="info-section ${
      options.medical
        ? "medical"
        : ""
    }">
      <h3>
        ${esc(title)}
      </h3>

      ${
        options.note
          ? `
            <p class="section-note">
              ${esc(options.note)}
            </p>
          `
          : ""
      }

      <div class="data-grid">
        ${visible
          .map(
            (
              [
                label,
                value
              ]
            ) => `
              <div class="data-card">
                <span>
                  ${esc(label)}
                </span>

                <strong>
                  ${esc(value)}
                </strong>
              </div>
            `
          )
          .join("")}
      </div>
    </section>
  `;
}

function showResult() {
  $("resultadoPanel")
    .classList
    .remove("hidden");

  $("resultadoPanel")
    .scrollIntoView({
      behavior:
        "smooth",
      block:
        "start"
    });
}

function toggleManual() {
  const panel =
    $("manualPanel");

  const hidden =
    panel.classList
      .toggle("hidden");

  $("btnToggleManual")
    .textContent =
    hidden
      ? "Probar escribiendo el código"
      : "Ocultar prueba manual";
}

function comprobarNfc() {
  const box =
    $("compatibilidadNfc");

  if (!box) {
    return;
  }

  if (
    "NDEFReader" in window
  ) {
    box.textContent =
      "Android compatible: presiona el botón y acerca la pulsera.";
    return;
  }

  box.textContent =
    "iPhone: acerca la pulsera a la parte superior del teléfono y toca la notificación NFC.";
}

function extractNfcCode(
  message
) {
  for (
    const record
    of message.records ||
    []
  ) {
    try {
      if (
        record.recordType ===
        "text"
      ) {
        const text =
          new TextDecoder(
            record.encoding ||
            "utf-8"
          ).decode(
            record.data
          );

        const codigo =
          extraerCodigoDesdeValor(
            text
          );

        if (codigo) {
          return codigo;
        }
      }

      if (
        record.recordType ===
        "url" ||
        record.recordType ===
        "absolute-url"
      ) {
        const url =
          new TextDecoder()
            .decode(
              record.data
            );

        const codigo =
          extraerCodigoDesdeValor(
            url
          );

        if (codigo) {
          return codigo;
        }
      }
    } catch {
      // continuar
    }
  }

  return "";
}

function extraerCodigoDesdeValor(
  value = ""
) {
  const raw =
    String(
      value ||
      ""
    ).trim();

  if (!raw) {
    return "";
  }

  try {
    const url =
      new URL(
        raw
      );

    const codigo =
      url.searchParams
        .get("nfc");

    if (codigo) {
      return sanitizeCode(
        codigo
      );
    }
  } catch {
    // no era URL
  }

  return sanitizeCode(
    raw
  );
}

async function callApiPublic(
  accion,
  payload
) {
  validateApiUrl();

  const response =
    await fetch(
      PORTAL_CONFIG.apiUrl,
      {
        method:
          "POST",

        headers: {
          "Content-Type":
            "application/json"
        },

        body:
          JSON.stringify({
            accion,
            ...payload
          })
      }
    );

  return parseApiResponse(
    response
  );
}

async function callApiSession(
  accion,
  payload
) {
  validateApiUrl();

  let response;

  try {
    response =
      await fetch(
        PORTAL_CONFIG.apiUrl,
        {
          method:
            "POST",

          headers: {
            "Content-Type":
              "application/json"
          },

          body:
            JSON.stringify({
              accion,

              sessionToken:
                state.sessionToken,

              ...payload
            })
        }
      );

  } catch (networkError) {
    /*
      Problema de conexión.

      NO eliminamos la sesión.
    */

    const error =
      new Error(
        "No fue posible conectar con el servidor."
      );

    error.status =
      0;

    error.cause =
      networkError;

    throw error;
  }

  let responsePayload = {};

  try {
    responsePayload =
      await response.json();
  } catch {
    responsePayload = {};
  }

  /*
    401 confirmado por backend.

    Aquí sí limpiamos la sesión porque el
    servidor nos está diciendo expresamente
    que el token ya no sirve.
  */

  if (
    response.status ===
    401
  ) {
    limpiarSesion();

    const error =
      new Error(
        responsePayload.error ||
        "La sesión venció. Vuelve a ingresar."
      );

    error.status =
      401;

    throw error;
  }

  if (
    !response.ok ||
    responsePayload.ok !== true
  ) {
    const error =
      new Error(
        responsePayload.error ||
        `Error de consulta (${response.status})`
      );

    error.status =
      response.status;

    throw error;
  }

  return responsePayload;
}

async function parseApiResponse(
  response
) {
  let payload = {};

  try {
    payload =
      await response.json();
  } catch {
    payload = {};
  }

  if (
    !response.ok ||
    payload.ok !== true
  ) {
    throw new Error(
      payload.error ||
      `Error de consulta (${response.status})`
    );
  }

  return payload;
}

function validateApiUrl() {
  if (
    !PORTAL_CONFIG.apiUrl ||
    PORTAL_CONFIG.apiUrl.includes(
      "PEGAR_URL"
    )
  ) {
    throw new Error(
      "Falta configurar la URL de la Cloud Function en config.js."
    );
  }
}

function limpiarSesion() {
  if (state.coordinacion) {
    sessionStorage.removeItem(LECTOR_COORD_TOKEN);
    state.sessionToken = "";
    state.activeGroup = null;
    state.codigoGrupoLeido = "";
    state.pendingNfcCode = "";
    return;
  }
  localStorage.removeItem(
    PORTAL_CONFIG.sessionTokenKey
  );

  localStorage.removeItem(
    PORTAL_CONFIG.activeGroupKey
  );

  sessionStorage.removeItem(
    PORTAL_CONFIG.pendingNfcKey
  );

  sessionStorage.removeItem(
    PORTAL_CONFIG.pendingModeKey
  );

  localStorage.removeItem(
    PORTAL_CONFIG.modeKey
  );
  
  localStorage.removeItem(
    PORTAL_CONFIG.activeAttendanceKey
  );
  
  localStorage.removeItem(
    PORTAL_CONFIG.attendanceModeKey
  );

  state.sessionToken =
    "";

  state.activeGroup =
    null;

  state.pendingNfcCode =
    "";

  state.modo =
    "";
}

async function solicitarUbicacionInicial() {
  if (
    !navigator.geolocation
  ) {
    actualizarEstadoUbicacion(
      "Ubicación no disponible en este dispositivo."
    );

    return;
  }

  const preference =
    localStorage.getItem(
      PORTAL_CONFIG.locationPreferenceKey
    );

  if (
    preference ===
    "denied"
  ) {
    actualizarEstadoUbicacion(
      "Ubicación desactivada. Las lecturas seguirán funcionando."
    );

    return;
  }

  await obtenerUbicacion({
    inicial:
      true
  });
}

async function recuperarUbicacionSilenciosa() {
  if (
    !navigator.geolocation
  ) {
    actualizarEstadoUbicacion(
      "Ubicación no disponible en este dispositivo."
    );

    return;
  }

  if (
    navigator.permissions?.query
  ) {
    try {
      const permission =
        await navigator.permissions.query({
          name:
            "geolocation"
        });

      if (
        permission.state ===
        "granted"
      ) {
        localStorage.setItem(
          PORTAL_CONFIG.locationPreferenceKey,
          "allowed"
        );

        await obtenerUbicacion({
          inicial:
            false
        });

        return;
      }

      if (
        permission.state ===
        "denied"
      ) {
        localStorage.setItem(
          PORTAL_CONFIG.locationPreferenceKey,
          "denied"
        );

        actualizarEstadoUbicacion(
          "Ubicación bloqueada en el navegador."
        );

        return;
      }

      /*
        Está en estado prompt.
        No mostramos el popup automáticamente
        durante una restauración silenciosa.
      */
      actualizarEstadoUbicacion(
        "Ubicación disponible. Se solicitará al usar una lectura."
      );

      return;
    } catch (error) {
      console.warn(
        "[lector-pulseras] permiso ubicación",
        error
      );
    }
  }

  const preference =
    localStorage.getItem(
      PORTAL_CONFIG.locationPreferenceKey
    );

  if (
    preference ===
    "allowed"
  ) {
    await obtenerUbicacion({
      inicial:
        false
    });
  }
}

function obtenerUbicacion({
  inicial = false
} = {}) {
  return new Promise(
    (
      resolve
    ) => {
      navigator.geolocation
        .getCurrentPosition(
          (
            position
          ) => {
            state.ubicacion = {
              lat:
                position.coords.latitude,

              lng:
                position.coords.longitude,

              accuracy:
                position.coords.accuracy,

              timestamp:
                Date.now()
            };

            localStorage.setItem(
              PORTAL_CONFIG.locationPreferenceKey,
              "allowed"
            );

            actualizarEstadoUbicacion(
              `Ubicación habilitada · precisión aproximada ${Math.round(
                position.coords.accuracy
              )} m`
            );

            resolve(
              state.ubicacion
            );
          },
          () => {
            state.ubicacion =
              null;

            if (inicial) {
              localStorage.setItem(
                PORTAL_CONFIG.locationPreferenceKey,
                "denied"
              );
            }

            actualizarEstadoUbicacion(
              "Ubicación no autorizada. Las lecturas seguirán funcionando."
            );

            resolve(
              null
            );
          },
          {
            enableHighAccuracy:
              true,

            timeout:
              8000,

            maximumAge:
              30000
          }
        );
    }
  );
}

async function activarModoFicha() {
  localStorage.setItem("raitrai_nfc_intencion_v2", "ficha_medica");
  state.modo =
    "ficha_medica";

  localStorage.setItem(
    PORTAL_CONFIG.modeKey,
    "ficha_medica"
  );

  localStorage.removeItem(
    PORTAL_CONFIG.attendanceModeKey
  );

  setState(
    "lectorEstado",
    "Acerca una pulsera para consultar su ficha médica.",
    false,
    true
  );

  /*
    En Android iniciamos Web NFC si el usuario
    presiona expresamente el botón.

    Si la pulsera abre directamente la URL,
    no necesitamos esta parte.
  */
  if (
    "NDEFReader" in window
  ) {
    await leerPulseraNfc();
  }
}

function irAAsistencia() {
  localStorage.setItem("raitrai_nfc_intencion_v2", "asistencia");
  if (
    !state.sessionToken
  ) {
    setState(
      "lectorEstado",
      "La sesión del grupo no está activa.",
      true
    );

    return;
  }

  /*
    Ahora sí dejamos expresamente marcado
    que el usuario decidió entrar a asistencia.
  */
  localStorage.setItem(
    PORTAL_CONFIG.attendanceModeKey,
    "active"
  );

  localStorage.setItem(
    PORTAL_CONFIG.modeKey,
    "asistencia"
  );

  window.location.href =
    "asistencia.html";
}

async function obtenerUbicacionLectura() {
  const preference =
    localStorage.getItem(
      PORTAL_CONFIG.locationPreferenceKey
    );

  if (
    preference !==
    "allowed"
  ) {
    return null;
  }

  return obtenerUbicacion({
    inicial:
      false
  });
}

function actualizarEstadoUbicacion(
  texto
) {
  const box =
    $("ubicacionEstado");

  if (box) {
    box.textContent =
      texto;
  }
}

function setState(
  id,
  message,
  error = false,
  ok = false
) {
  const element =
    $(id);

  if (!element) {
    return;
  }

  element.textContent =
    message;

  element.classList
    .toggle(
      "error",
      error
    );

  element.classList
    .toggle(
      "ok",
      ok
    );
}

function setDisabled(
  id,
  disabled
) {
  const element =
    $(id);

  if (element) {
    element.disabled =
      disabled;
  }
}

function normalizarNumeroNegocio(
  value = ""
) {
  return String(
    value
  ).replace(
    /\D/g,
    ""
  );
}

function sanitizeCode(
  value = ""
) {
  return String(
    value
  )
    .normalize("NFD")
    .replace(
      /[\u0300-\u036f]/g,
      ""
    )
    .trim()
    .toUpperCase()
    .replace(
      /[^A-Z0-9-]/g,
      ""
    )
    .slice(
      0,
      100
    );
}

function normalizeSearch(
  value = ""
) {
  return String(
    value
  )
    .normalize("NFD")
    .replace(
      /[\u0300-\u036f]/g,
      ""
    )
    .toLowerCase()
    .trim();
}

function translateNfcError(
  error
) {
  if (
    error?.name ===
    "NotAllowedError"
  ) {
    return "Permiso NFC rechazado o lectura cancelada.";
  }

  if (
    error?.name ===
    "NotSupportedError"
  ) {
    return "El teléfono, el navegador o la pulsera no son compatibles con Web NFC.";
  }

  if (
    error?.name ===
    "AbortError"
  ) {
    return "La lectura NFC fue cancelada.";
  }

  return error?.message ||
    "No fue posible iniciar la lectura NFC.";
}

function esc(
  value = ""
) {
  return String(
    value
  )
    .replaceAll(
      "&",
      "&amp;"
    )
    .replaceAll(
      "<",
      "&lt;"
    )
    .replaceAll(
      ">",
      "&gt;"
    )
    .replaceAll(
      '"',
      "&quot;"
    )
    .replaceAll(
      "'",
      "&#039;"
    );
}

function escAttribute(
  value = ""
) {
  return esc(
    value
  );
}
