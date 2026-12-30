// De quién es lo que enseña esta página: de este Kulture o de otro que haya abierto en el ordenador (/?trabajo=<puerto>). Lo que se pregunta a otro pasa por este.

const asked = Number(new URLSearchParams(globalThis.location?.search ?? "").get("trabajo"))
/** El puerto del otro, o null si es el de aquí. */
export const OTHER = Number.isInteger(asked) && asked > 0 && asked < 65536 && String(asked) !== globalThis.location?.port ? asked : null
export const at = (url) => (OTHER ? `/trabajo/${OTHER}${url}` : url)
/** La página de un trabajo. */
export const pageOf = (w) => (w.own ? "/" : `/?trabajo=${w.port}`)
