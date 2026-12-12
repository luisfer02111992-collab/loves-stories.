import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Clock3, Play, Search, Square, PackagePlus, Hourglass, Mic, MicOff,
  RotateCcw, Check, ChevronRight
} from "lucide-react";
import { supabase } from "../lib/supabase";
import type { Product } from "../lib/types";

type ProductoLive = Pick<Product, "id" | "code" | "name" | "price" | "stock_available" | "image_url">;
type LiveEntry = {
  id: string;
  dictated_customer_name: string | null;
  customer_name: string | null;
  quantity: number;
  ring_size: string | null;
  status: string;
};
type LiveEvent = {
  id: string;
  product_id: string;
  product_code: string | null;
  product_name: string | null;
  product_image_url: string | null;
  price: number | null;
  stock_available: number;
  shown_at: string;
  elapsed_seconds: number;
  items: LiveEntry[];
};

function hhmmss(total: number) {
  const s = Math.max(0, Math.floor(total));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return [h, m, sec].map((n) => String(n).padStart(2, "0")).join(":");
}

const NUMEROS: Record<string, number> = {
  un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5,
  seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12,
  trece: 13, catorce: 14, quince: 15, dieciseis: 16, diecisiete: 17,
  dieciocho: 18, diecinueve: 19, veinte: 20, veintiuno: 21, veintiuna: 21,
  veintidos: 22, veintitres: 23, veinticuatro: 24, veinticinco: 25,
  veintiseis: 26, veintisiete: 27, veintiocho: 28, veintinueve: 29,
  treinta: 30, cuarenta: 40, cincuenta: 50,
};

function numeroDesdeVoz(valor: string) {
  const normalizado = valor.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (/^\d+$/.test(normalizado)) return Number(normalizado);
  return NUMEROS[normalizado] ?? null;
}

function separarPedidosDictados(texto: string) {
  return texto
    .replace(/[.!?¡¿]/g, ",")
    .split(/[,;]|\s+y\s+/i)
    .map((parte) => {
      let limpio = parte
        .replace(/\b(?:repito|repite|anotame|anótame|anote|anota|por favor|me pide|me pidió|te pago|pago|te anoto|anoto)\b/gi, " ")
        .trim();

      const tallaMatch = limpio.match(/\btalla\s+([\p{L}\d]+)/iu);
      const talla = tallaMatch?.[1] ?? "";
      if (tallaMatch) limpio = limpio.replace(tallaMatch[0], " ");

      const cantidadMatch = limpio.match(/(?:^|\s)(\d+|[\p{L}]+)\s*$/u);
      if (!cantidadMatch) return null;
      const cantidad = numeroDesdeVoz(cantidadMatch[1]);
      if (!cantidad || cantidad < 1) return null;

      const nombre = limpio.slice(0, cantidadMatch.index).trim().replace(/[,:-]+$/g, "").trim();
      if (!nombre) return null;
      return { nombre, cantidad, talla };
    })
    .filter((pedido): pedido is { nombre: string; cantidad: number; talla: string } => Boolean(pedido));
}

export default function Live() {
  const [liveId, setLiveId] = useState<string | null>(null);
  const [inicio, setInicio] = useState<string | null>(null);
  const [segundos, setSegundos] = useState(0);
  const [busqueda, setBusqueda] = useState("");
  const [productos, setProductos] = useState<ProductoLive[]>([]);
  const [producto, setProducto] = useState<ProductoLive | null>(null);
  const [eventoId, setEventoId] = useState<string | null>(null);
  const [eventos, setEventos] = useState<LiveEvent[]>([]);
  const [cliente, setCliente] = useState("");
  const [cantidad, setCantidad] = useState(1);
  const [talla, setTalla] = useState("");
  const [procesando, setProcesando] = useState(false);
  const [mensaje, setMensaje] = useState("");
  const [error, setError] = useState("");
  const [escuchando, setEscuchando] = useState(false);

  const reconocimiento = useRef<any>(null);
  const escuchaSolicitada = useRef(false);
  const colaVoz = useRef<Promise<void>>(Promise.resolve());
  const inputCodigo = useRef<HTMLInputElement>(null);
  const actual = useRef<{ liveId: string | null; eventoId: string | null; producto: ProductoLive | null }>({
    liveId: null, eventoId: null, producto: null,
  });
  actual.current = { liveId, eventoId, producto };

  useEffect(() => {
    if (!inicio) return;
    const actualizar = () => setSegundos(Math.floor((Date.now() - new Date(inicio).getTime()) / 1000));
    actualizar();
    const id = window.setInterval(actualizar, 1000);
    return () => window.clearInterval(id);
  }, [inicio]);

  async function cargarEventos(sessionId: string) {
    const { data, error: rpcError } = await supabase.rpc("get_live_product_events", {
      p_live_session_id: sessionId,
    });
    if (rpcError) throw rpcError;
    const rows = (Array.isArray(data) ? data : []) as LiveEvent[];
    setEventos(rows);
    return rows;
  }

  useEffect(() => {
    let cancelado = false;
    async function recuperarLiveActivo() {
      const { data, error: rpcError } = await supabase.rpc("get_live_orders");
      if (rpcError || cancelado) return;
      const lives = (Array.isArray(data) ? data : []) as Array<{
        id: string; started_at: string; status: string;
      }>;
      const activo = lives.find((item) => item.status === "active");
      if (!activo) return;

      setLiveId(activo.id);
      setInicio(activo.started_at);
      try {
        const rows = await cargarEventos(activo.id);
        if (cancelado || rows.length === 0) return;
        const ultimo = rows[0];
        setProducto({
          id: ultimo.product_id,
          code: ultimo.product_code ?? "",
          name: ultimo.product_name ?? "",
          price: Number(ultimo.price ?? 0),
          stock_available: Number(ultimo.stock_available ?? 0),
          image_url: ultimo.product_image_url,
        });
        setEventoId(ultimo.id);
      } catch (e: any) {
        if (!cancelado) setError(e?.message || "No se pudieron recuperar los productos del Live.");
      }
    }
    void recuperarLiveActivo();
    return () => { cancelado = true; };
  }, []);

  useEffect(() => {
    const q = busqueda.trim();
    if (!q) {
      setProductos([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      const { data, error: queryError } = await supabase
        .from("products")
        .select("id,code,name,price,stock_available,image_url")
        .is("deleted_at", null)
        .eq("active", true)
        .or(`code.ilike.%${q}%,name.ilike.%${q}%`)
        .order("code")
        .limit(12);
      if (!queryError) setProductos((data as ProductoLive[]) ?? []);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [busqueda]);

  const activo = Boolean(liveId);
  const eventoActual = useMemo(
    () => eventos.find((evento) => evento.id === eventoId) ?? null,
    [eventos, eventoId],
  );

  function detenerVoz() {
    escuchaSolicitada.current = false;
    try { reconocimiento.current?.stop(); } catch { /* El reconocimiento puede estar detenido. */ }
    setEscuchando(false);
  }

  function pasarModelo() {
    setProducto(null);
    setEventoId(null);
    setCliente("");
    setCantidad(1);
    setTalla("");
    setMensaje("Producto cerrado. Ingresa o escanea el siguiente código.");
    window.setTimeout(() => inputCodigo.current?.focus(), 0);
  }

  async function guardarPedido(nombre: string, unidades: number, tallaDicha: string | null) {
    const contexto = actual.current;
    if (!contexto.liveId || !contexto.eventoId || !contexto.producto) {
      throw new Error("Primero selecciona o escanea el producto.");
    }
    const { error: rpcError } = await supabase.rpc("live_upsert_preassignment", {
      p_live_session_id: contexto.liveId,
      p_live_product_event_id: contexto.eventoId,
      p_product_id: contexto.producto.id,
      p_dictated_customer_name: nombre,
      p_quantity: unidades,
      p_ring_size: tallaDicha,
    });
    if (rpcError) throw rpcError;

    const rows = await cargarEventos(contexto.liveId);
    const actualizada = rows.find((evento) => evento.id === contexto.eventoId);
    if (actualizada) {
      setProducto((prev) => prev ? { ...prev, stock_available: Number(actualizada.stock_available ?? prev.stock_available) } : prev);
    }
    setMensaje(`Guardado: ${nombre} · ${unidades} unidad(es)${tallaDicha ? ` · talla ${tallaDicha}` : ""} · ${contexto.producto.code}.`);
    setError("");
  }

  async function procesarFraseVoz(frase: string) {
    const comando = /\b(?:pasamos|paso|pasa)\s+(?:al\s+)?modelo\b/i.exec(frase);
    const textoPedidos = comando ? frase.slice(0, comando.index) : frase;
    const pedidos = separarPedidosDictados(textoPedidos);

    for (const pedido of pedidos) {
      try {
        await guardarPedido(pedido.nombre, pedido.cantidad, pedido.talla || null);
      } catch (e: any) {
        setError(e?.message || "No se pudo guardar el pedido dictado.");
        return;
      }
    }

    if (!pedidos.length && !comando) {
      setError(`No entendí “${frase}”. Di el nombre y luego la cantidad, por ejemplo: “María dos”.`);
      return;
    }
    if (comando) pasarModelo();
  }

  function iniciarVoz() {
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setError("Este navegador no ofrece dictado de voz. Abre Love’s Stories en Chrome y permite el micrófono.");
      return;
    }

    detenerVoz();
    const rec = new SpeechRecognition();
    reconocimiento.current = rec;
    escuchaSolicitada.current = true;
    rec.lang = "es-BO";
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (event: any) => {
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const resultado = event.results[index];
        if (!resultado.isFinal) continue;
        const frase = String(resultado[0]?.transcript ?? "").trim();
        if (!frase) continue;
        colaVoz.current = colaVoz.current
          .then(() => procesarFraseVoz(frase))
          .catch((e: any) => setError(e?.message || "Falló el guardado del dictado."));
      }
    };
    rec.onerror = (event: any) => {
      if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        escuchaSolicitada.current = false;
        setEscuchando(false);
        setError("Permite el uso del micrófono en Chrome para dictar los pedidos.");
      } else if (event.error !== "no-speech" && event.error !== "aborted") {
        setError(`No se pudo reconocer la voz: ${event.error}`);
      }
    };
    rec.onend = () => {
      if (!escuchaSolicitada.current) {
        setEscuchando(false);
        return;
      }
      try { rec.start(); } catch { /* Chrome puede estar reiniciando el reconocimiento. */ }
    };
    try {
      rec.start();
      setEscuchando(true);
      setError("");
      setMensaje("Escuchando. Cada nombre y cantidad se guarda al terminar de dictarlo.");
    } catch (e: any) {
      escuchaSolicitada.current = false;
      setEscuchando(false);
      setError(e?.message || "No se pudo iniciar el micrófono.");
    }
  }

  async function iniciarLive() {
    setProcesando(true);
    setMensaje("");
    setError("");
    const { data, error: rpcError } = await supabase.rpc("start_live_session", { p_notes: null });
    setProcesando(false);
    if (rpcError) {
      setError(rpcError.message);
      return;
    }
    const id = data as string;
    setLiveId(id);
    setInicio(new Date().toISOString());
    setSegundos(0);
    setEventos([]);
    setProducto(null);
    setEventoId(null);
    setMensaje("Live iniciado. Escanea o escribe el código del producto.");
  }

  async function finalizarLive() {
    if (!liveId) return;
    if (!window.confirm("¿Finalizar este Live? Los pedidos guardados seguirán disponibles en Pedidos Live.")) return;
    setProcesando(true);
    const { error: rpcError } = await supabase.rpc("finish_live_session", { p_live_session_id: liveId });
    setProcesando(false);
    if (rpcError) {
      setError(rpcError.message);
      return;
    }
    detenerVoz();
    setLiveId(null);
    setInicio(null);
    setSegundos(0);
    setProducto(null);
    setEventoId(null);
    setMensaje("Live finalizado. Los pedidos quedaron guardados para repartir.");
  }

  async function mostrarProducto(p: ProductoLive) {
    if (!liveId) return;
    setProcesando(true);
    setMensaje("");
    setError("");
    const { data, error: rpcError } = await supabase.rpc("live_show_product", {
      p_live_session_id: liveId,
      p_product_id: p.id,
      p_live_image_url: null,
    });
    setProcesando(false);
    if (rpcError) {
      setError(rpcError.message);
      return;
    }
    setProducto(p);
    setEventoId(data as string);
    setBusqueda("");
    setProductos([]);
    setCliente("");
    setCantidad(1);
    setTalla("");
    try { await cargarEventos(liveId); } catch (e: any) { setError(e?.message || "Producto mostrado, pero no se pudo actualizar el historial."); }
    setMensaje(`Producto ${p.code} listo. Dicta los nombres y cantidades.`);
  }

  function reabrirEvento(evento: LiveEvent) {
    setProducto({
      id: evento.product_id,
      code: evento.product_code ?? "",
      name: evento.product_name ?? "",
      price: Number(evento.price ?? 0),
      stock_available: Number(evento.stock_available ?? 0),
      image_url: evento.product_image_url,
    });
    setEventoId(evento.id);
    setBusqueda("");
    setProductos([]);
    setMensaje(`Volviste a ${evento.product_code}. Los nuevos pedidos se guardarán en este mismo producto.`);
    setError("");
  }

  async function registrarManual(tipo: "pending" | "waiting") {
    if (!liveId || !eventoId || !producto) {
      setError("Primero selecciona o escanea un producto.");
      return;
    }
    if (!cliente.trim()) {
      setError("Escribe el nombre de la clienta.");
      return;
    }

    setProcesando(true);
    setError("");
    try {
      if (tipo === "pending") {
        await guardarPedido(cliente.trim(), cantidad, talla.trim() || null);
      } else {
        const { error: rpcError } = await supabase.rpc("live_add_waiting", {
          p_live_session_id: liveId,
          p_live_product_event_id: eventoId,
          p_product_id: producto.id,
          p_customer_id: null,
          p_dictated_customer_name: cliente.trim(),
          p_quantity: cantidad,
        });
        if (rpcError) throw rpcError;
        await cargarEventos(liveId);
        setMensaje(`${cliente.trim()} quedó guardada en lista de espera.`);
      }
      setCliente("");
      setCantidad(1);
      setTalla("");
    } catch (e: any) {
      setError(e?.message || "No se pudo guardar el pedido.");
    } finally {
      setProcesando(false);
    }
  }

  async function seleccionarCodigo() {
    const q = busqueda.trim();
    if (!q || procesando || !liveId) {
      if (!q && eventoId) pasarModelo();
      return;
    }

    setProcesando(true);
    setError("");
    let elegido = productos.find((p) => p.code?.toLowerCase() === q.toLowerCase()) ?? productos[0];
    if (!elegido) {
      const { data, error: queryError } = await supabase
        .from("products")
        .select("id,code,name,price,stock_available,image_url")
        .is("deleted_at", null)
        .eq("active", true)
        .or(`code.ilike.%${q}%,name.ilike.%${q}%`)
        .order("code")
        .limit(12);
      if (queryError) {
        setProcesando(false);
        setError(queryError.message);
        return;
      }
      const rows = (data as ProductoLive[]) ?? [];
      elegido = rows.find((p) => p.code?.toLowerCase() === q.toLowerCase()) ?? rows[0];
    }
    setProcesando(false);
    if (elegido) await mostrarProducto(elegido);
    else setError(`No encontré el producto “${q}”.`);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-[#54263b]">🔴 Live</h1>
          <p className="text-sm text-[#6f5962]">Escanea el código, dicta cada pedido y queda guardado al instante.</p>
        </div>
        {!activo ? (
          <button disabled={procesando} onClick={iniciarLive} className="flex items-center gap-2 rounded-lg bg-[#7A2540] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">
            <Play size={17} /> Iniciar Live
          </button>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-2 rounded-lg bg-white px-4 py-2.5 font-mono text-lg font-bold text-[#54263b] shadow-sm">
              <Clock3 size={18} /> {hhmmss(segundos)}
            </div>
            <button onClick={escuchando ? detenerVoz : iniciarVoz} className={`flex items-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold text-white ${escuchando ? "bg-green-700" : "bg-[#8b2148]"}`}>
              {escuchando ? <Mic size={17} /> : <MicOff size={17} />}
              {escuchando ? "Micrófono activo" : "Activar micrófono"}
            </button>
            <button disabled={procesando} onClick={finalizarLive} className="flex items-center gap-2 rounded-lg bg-[#2B1E2E] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">
              <Square size={16} /> Finalizar Live
            </button>
          </div>
        )}
      </div>

      {mensaje && <div className="rounded-lg border border-[#dfcbd2] bg-white px-4 py-3 text-sm text-[#54263b]">{mensaje}</div>}
      {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>}

      {!activo ? (
        <div className="rounded-xl border border-[#dfcbd2] bg-white p-8 text-center text-sm text-[#6f5962]">
          Presiona <strong>Iniciar Live</strong> para comenzar. Si ya había un Live activo, se recupera automáticamente.
        </div>
      ) : (
        <>
          <div className="rounded-xl border border-[#dfcbd2] bg-white p-4 shadow-sm">
            <label className="mb-2 block text-sm font-semibold text-[#54263b]">Código o nombre del producto</label>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-3 text-[#8d6d78]" size={18} />
                <input
                  ref={inputCodigo}
                  autoFocus
                  value={busqueda}
                  onChange={(e) => setBusqueda(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void seleccionarCodigo();
                    }
                  }}
                  placeholder="Escanea con la pistola o escribe el código"
                  className="w-full rounded-lg border border-[#d8c6cc] py-2.5 pl-10 pr-3 outline-none focus:border-[#8d465f]"
                />
              </div>
              <button onClick={() => void seleccionarCodigo()} disabled={procesando || !busqueda.trim()} className="rounded-lg bg-[#7A2540] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
                Abrir producto
              </button>
              {eventoId && <button onClick={pasarModelo} className="rounded-lg border border-[#b995a2] px-3 py-2 text-sm text-[#54263b]">Pasamos modelo</button>}
            </div>
            {productos.length > 0 && (
              <div className="mt-2 divide-y overflow-hidden rounded-lg border">
                {productos.map((p) => (
                  <button key={p.id} onClick={() => void mostrarProducto(p)} className="flex w-full items-center gap-3 bg-white p-3 text-left hover:bg-[#fff7f9]">
                    {p.image_url ? <img src={p.image_url} alt="" className="h-12 w-12 rounded-md object-cover" /> : <div className="h-12 w-12 rounded-md bg-[#eee5e8]" />}
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold text-[#54263b]">{p.code} · {p.name}</div>
                      <div className="text-xs text-gray-500">Disponible: {p.stock_available} · {Number(p.price).toFixed(2)} Bs</div>
                    </div>
                    <ChevronRight size={18} className="text-[#9b7180]" />
                  </button>
                ))}
              </div>
            )}
          </div>

          {producto && eventoId && (
            <div className="rounded-xl border border-[#dfcbd2] bg-white p-4 shadow-sm">
              <div className="flex flex-wrap gap-4">
                {producto.image_url ? <img src={producto.image_url} alt="" className="h-24 w-24 rounded-lg object-cover" /> : <div className="h-24 w-24 rounded-lg bg-[#eee5e8]" />}
                <div className="flex-1">
                  <div className="text-xl font-bold text-[#54263b]">{producto.code} · {producto.name}</div>
                  <div className="mt-1 text-sm font-semibold">Disponible ahora: {producto.stock_available}</div>
                  <div className="text-xs text-gray-500">Aparición del modelo: {hhmmss(eventoActual?.elapsed_seconds ?? segundos)}</div>
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                    <span className={`rounded-full px-2.5 py-1 font-semibold ${escuchando ? "bg-green-100 text-green-800" : "bg-[#f7e8ee] text-[#6d2943]"}`}>
                      {escuchando ? "Escuchando dictado" : "Micrófono apagado"}
                    </span>
                    <span className="text-[#806270]">Di: “María dos, Sofía tres” · “pasamos modelo” cierra este producto.</span>
                  </div>
                </div>
              </div>

              <div className="mt-4 rounded-lg border border-[#ead8de] bg-[#fffafb] p-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <strong className="text-sm text-[#54263b]">Pedidos guardados en este producto</strong>
                  <span className="text-xs text-[#806270]">{eventoActual?.items.length ?? 0} registros</span>
                </div>
                {eventoActual?.items.length ? (
                  <div className="flex flex-wrap gap-2">
                    {eventoActual.items.map((item) => (
                      <span key={item.id} className="rounded-full border border-[#e4cbd4] bg-white px-3 py-1.5 text-sm text-[#54263b]">
                        {item.customer_name || item.dictated_customer_name || "Sin nombre"} · {item.quantity}{item.ring_size ? ` · talla ${item.ring_size}` : ""}
                      </span>
                    ))}
                  </div>
                ) : <div className="text-sm text-[#806270]">Aún no hay pedidos para este producto.</div>}
              </div>

              <details className="mt-4">
                <summary className="cursor-pointer text-sm font-semibold text-[#6d2943]">Registrar manualmente o dejar en espera</summary>
                <div className="mt-3 grid gap-3 md:grid-cols-4">
                  <div className="md:col-span-2">
                    <label className="mb-1 block text-xs font-semibold">Nombre de la clienta</label>
                    <input value={cliente} onChange={(e) => setCliente(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); pasarModelo(); } }} placeholder="Ej.: María" className="w-full rounded-lg border border-[#d8c6cc] px-3 py-2.5" />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold">Cantidad</label>
                    <input type="number" min={1} value={cantidad} onChange={(e) => setCantidad(Math.max(1, Number(e.target.value) || 1))} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); pasarModelo(); } }} className="w-full rounded-lg border border-[#d8c6cc] px-3 py-2.5" />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold">Talla si corresponde</label>
                    <input value={talla} onChange={(e) => setTalla(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); pasarModelo(); } }} placeholder="Ej.: 7" className="w-full rounded-lg border border-[#d8c6cc] px-3 py-2.5" />
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button disabled={procesando} onClick={() => void registrarManual("pending")} className="flex items-center gap-2 rounded-lg bg-[#7A2540] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">
                    <PackagePlus size={17} /> Guardar y reservar
                  </button>
                  <button disabled={procesando} onClick={() => void registrarManual("waiting")} className="flex items-center gap-2 rounded-lg border border-[#b995a2] bg-white px-4 py-2.5 text-sm font-semibold text-[#54263b] disabled:opacity-50">
                    <Hourglass size={17} /> Guardar en espera
                  </button>
                </div>
              </details>
            </div>
          )}

          <div className="rounded-xl border border-[#dfcbd2] bg-white p-4 shadow-sm">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div>
                <h2 className="font-bold text-[#54263b]">Productos mostrados en este Live</h2>
                <p className="text-xs text-[#806270]">Abre uno anterior para dictar pedidos en ese mismo producto.</p>
              </div>
              <button onClick={() => liveId && void cargarEventos(liveId)} className="rounded-lg border border-[#d8c6cc] p-2 text-[#6d2943]" title="Actualizar productos">
                <RotateCcw size={16} />
              </button>
            </div>
            <div className="space-y-2">
              {eventos.map((evento) => {
                const seleccionado = eventoId === evento.id;
                const unidades = evento.items.filter((item) => item.status === "pending" || item.status === "waiting").reduce((sum, item) => sum + Number(item.quantity || 0), 0);
                return (
                  <button key={evento.id} onClick={() => reabrirEvento(evento)} className={`flex w-full items-center gap-3 rounded-lg border p-3 text-left ${seleccionado ? "border-[#8b2148] bg-[#fff3f7]" : "border-[#ead8de] bg-white hover:bg-[#fffafb]"}`}>
                    {evento.product_image_url ? <img src={evento.product_image_url} alt="" className="h-12 w-12 rounded-md object-cover" /> : <div className="h-12 w-12 rounded-md bg-[#eee5e8]" />}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold text-[#54263b]">{evento.product_code} · {evento.product_name}</span>
                      <span className="block text-xs text-[#806270]">{evento.items.length} registros · {unidades} unidades guardadas · {hhmmss(evento.elapsed_seconds)}</span>
                    </span>
                    {seleccionado && <Check size={17} className="text-[#8b2148]" />}
                  </button>
                );
              })}
              {eventos.length === 0 && <div className="rounded-lg bg-[#fffafb] p-4 text-sm text-[#806270]">Los productos aparecerán aquí al abrirlos.</div>}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
