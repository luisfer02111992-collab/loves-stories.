create or replace function public.catalog_reserve(
  p_catalog_product_id uuid,
  p_session_id text,
  p_quantity integer
)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_stock integer;
  v_reserved integer;
  v_available integer;
begin
  select stock_available
  into v_stock
  from public.catalog_products
  where id = p_catalog_product_id
  for update;

  select coalesce(sum(quantity), 0)
  into v_reserved
  from public.catalog_reservations
  where catalog_product_id = p_catalog_product_id
    and expires_at > now()
    and session_id <> p_session_id;

  v_available := v_stock - v_reserved;
  if v_available < p_quantity then
    return false;
  end if;

  delete from public.catalog_reservations
  where catalog_product_id = p_catalog_product_id
    and session_id = p_session_id;

  insert into public.catalog_reservations (
    catalog_product_id,
    session_id,
    quantity,
    expires_at
  )
  values (
    p_catalog_product_id,
    p_session_id,
    p_quantity,
    now() + interval '2 hours'
  );

  return true;
end;
$function$;
