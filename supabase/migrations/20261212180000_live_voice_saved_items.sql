-- Live: guardar pedidos hablados por aparición del producto y conservar talla.
-- La sincronización automática general del catálogo se omite solo durante las
-- reservas Live; el RPC decide si se descuenta también el catálogo.
create or replace function public.sync_catalog_stock()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if current_setting('app.live_skip_catalog_sync', true) = 'on' then
    return NEW;
  end if;

  update public.catalog_products
    set stock_available = NEW.stock_available
    where product_id = NEW.id
      and catalog_products.stock_available > NEW.stock_available;
  return NEW;
end;
$function$;

create or replace function public.change_live_preassignment_quantity(
  p_preassignment_id uuid,
  p_new_quantity integer
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_product uuid;
  v_catalog uuid;
  v_old integer;
  v_status text;
  v_size text;
  v_diff integer;
  v_available integer;
  v_cat integer;
  v_ring boolean;
  v_variant jsonb;
  v_size_available integer;
  v_reserved integer;
begin
  if not public.is_staff() then
    raise exception 'Usuario no autorizado';
  end if;
  if p_new_quantity is null or p_new_quantity <= 0 then
    raise exception 'La cantidad debe ser mayor a cero';
  end if;

  select product_id, catalog_product_id, quantity, status, ring_size
  into v_product, v_catalog, v_old, v_status, v_size
  from public.live_preassignments
  where id = p_preassignment_id
  for update;

  if not found then raise exception 'No se encontró la preasignación'; end if;
  if v_status <> 'pending' then
    raise exception 'Solo se puede modificar una preasignación pendiente';
  end if;

  select stock_available, (coalesce(name, '') ilike '%anill%')
  into v_available, v_ring
  from public.products
  where id = v_product
  for update;

  if not found then raise exception 'No se encontró el producto'; end if;
  if not v_ring and v_catalog is not null then
    select exists(
      select 1 from public.catalog_products
      where id = v_catalog and variant_type = 'ring_size'
    ) into v_ring;
  end if;

  v_diff := p_new_quantity - v_old;
  perform set_config('app.live_skip_catalog_sync', 'on', true);

  if v_diff > 0 then
    if v_available < v_diff then
      raise exception 'Stock insuficiente para aumentar la cantidad (disponible: %)', v_available;
    end if;
    if v_catalog is not null then
      select stock_available, coalesce(variant_stock, '{}'::jsonb)
      into v_cat, v_variant
      from public.catalog_products
      where id = v_catalog and active = true
      for update;

      if not found then raise exception 'Producto de catálogo no encontrado'; end if;
      select coalesce(sum(quantity), 0)::integer
      into v_reserved
      from public.catalog_reservations
      where catalog_product_id = v_catalog and expires_at > now();

      if v_cat - v_reserved < v_diff then
        raise exception 'Catálogo insuficiente para aumentar la cantidad';
      end if;

      if v_ring and v_size is not null and exists(
        select 1 from public.catalog_products
        where id = v_catalog and variant_type = 'ring_size'
      ) then
        v_size_available := coalesce((v_variant ->> v_size)::integer, 0);
        select coalesce(sum(quantity), 0)::integer
        into v_reserved
        from public.catalog_reservations
        where catalog_product_id = v_catalog
          and expires_at > now()
          and variant_key = v_size;

        if v_size_available - v_reserved < v_diff then
          raise exception 'Catálogo insuficiente para la talla %', v_size;
        end if;
        v_variant := jsonb_set(v_variant, array[v_size], to_jsonb(v_size_available - v_diff), true);
      end if;

      update public.catalog_products
      set stock_available = stock_available - v_diff,
          variant_stock = case
            when v_ring and variant_type = 'ring_size' then v_variant
            else variant_stock
          end
      where id = v_catalog;
    end if;

    update public.products
    set stock_reserved = stock_reserved + v_diff, updated_at = now()
    where id = v_product;
  elsif v_diff < 0 then
    update public.products
    set stock_reserved = greatest(stock_reserved + v_diff, 0), updated_at = now()
    where id = v_product;

    if v_catalog is not null then
      update public.catalog_products
      set stock_available = stock_available + abs(v_diff),
          variant_stock = case
            when v_ring and variant_type = 'ring_size' and v_size is not null
              then jsonb_set(
                coalesce(variant_stock, '{}'::jsonb),
                array[v_size],
                to_jsonb(coalesce((variant_stock ->> v_size)::integer, 0) + abs(v_diff)),
                true
              )
            else variant_stock
          end
      where id = v_catalog;
    end if;
  end if;

  update public.live_preassignments
  set quantity = p_new_quantity, modified_at = now()
  where id = p_preassignment_id;
end;
$function$;

create or replace function public.reject_live_preassignment(p_preassignment_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_product uuid;
  v_catalog uuid;
  v_qty integer;
  v_status text;
  v_size text;
  v_ring boolean;
begin
  if not public.is_staff() then raise exception 'Usuario no autorizado'; end if;

  select product_id, catalog_product_id, quantity, status, ring_size
  into v_product, v_catalog, v_qty, v_status, v_size
  from public.live_preassignments
  where id = p_preassignment_id
  for update;

  if not found then raise exception 'No se encontró la preasignación'; end if;
  if v_status <> 'pending' then raise exception 'La preasignación ya fue procesada'; end if;

  select coalesce(name, '') ilike '%anill%'
  into v_ring
  from public.products
  where id = v_product
  for update;

  perform set_config('app.live_skip_catalog_sync', 'on', true);
  update public.products
  set stock_reserved = greatest(stock_reserved - v_qty, 0), updated_at = now()
  where id = v_product;

  if v_catalog is not null then
    update public.catalog_products
    set stock_available = stock_available + v_qty,
        variant_stock = case
          when v_ring and variant_type = 'ring_size' and v_size is not null
            then jsonb_set(
              coalesce(variant_stock, '{}'::jsonb),
              array[v_size],
              to_jsonb(coalesce((variant_stock ->> v_size)::integer, 0) + v_qty),
              true
            )
          else variant_stock
        end
    where id = v_catalog;
  end if;

  update public.live_preassignments
  set status = 'rejected', resolved_at = now()
  where id = p_preassignment_id;
end;
$function$;

create or replace function public.live_upsert_preassignment(
  p_live_session_id uuid,
  p_live_product_event_id uuid,
  p_product_id uuid,
  p_dictated_customer_name text,
  p_quantity integer,
  p_ring_size text default null
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_name text := nullif(trim(p_dictated_customer_name), '');
  v_size text := nullif(trim(p_ring_size), '');
  v_session_status text;
  v_existing_id uuid;
  v_existing_status text;
  v_existing_size text;
  v_old_quantity integer;
  v_product_available integer;
  v_catalog_id uuid;
  v_catalog_available integer;
  v_catalog_variant_type text;
  v_variant_stock jsonb;
  v_variant_available integer;
  v_reserved integer;
  v_preassignment_id uuid;
begin
  if not public.is_staff() then raise exception 'Usuario no autorizado'; end if;
  if v_name is null then raise exception 'Debes indicar el nombre de la clienta'; end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'La cantidad debe ser mayor a cero'; end if;

  select status into v_session_status
  from public.live_sessions
  where id = p_live_session_id
  for update;
  if not found then raise exception 'No se encontró el Live'; end if;
  if v_session_status <> 'active' then raise exception 'El Live ya no está activo'; end if;

  if not exists(
    select 1 from public.live_product_events
    where id = p_live_product_event_id
      and live_session_id = p_live_session_id
      and product_id = p_product_id
  ) then
    raise exception 'El producto seleccionado no corresponde a esta aparición del Live';
  end if;

  if v_size is null then
    select id, status, ring_size, quantity
    into v_existing_id, v_existing_status, v_existing_size, v_old_quantity
    from public.live_preassignments
    where live_product_event_id = p_live_product_event_id
      and lower(trim(coalesce(dictated_customer_name, ''))) = lower(v_name)
      and status = 'pending'
    order by created_at desc
    limit 1
    for update;
  else
    select id, status, ring_size, quantity
    into v_existing_id, v_existing_status, v_existing_size, v_old_quantity
    from public.live_preassignments
    where live_product_event_id = p_live_product_event_id
      and lower(trim(coalesce(dictated_customer_name, ''))) = lower(v_name)
      and ring_size = v_size
      and status = 'pending'
    order by created_at desc
    limit 1
    for update;
  end if;

  if v_existing_id is not null then
    if v_existing_status <> 'pending' then
      raise exception 'Este registro ya fue repartido o rechazado; edítalo desde Pedidos Live';
    end if;

    if p_quantity <> v_old_quantity then
      perform public.change_live_preassignment_quantity(v_existing_id, p_quantity);
    end if;

    update public.live_preassignments
    set dictated_customer_name = v_name,
        ring_size = coalesce(v_size, v_existing_size),
        modified_at = now()
    where id = v_existing_id;

    return v_existing_id;
  end if;

  select stock_available
  into v_product_available
  from public.products
  where id = p_product_id and active = true and deleted_at is null
  for update;

  if not found then raise exception 'No se encontró el producto'; end if;
  if v_product_available < p_quantity then
    raise exception 'No hay suficiente stock disponible (disponible: %, solicitado: %)',
      v_product_available, p_quantity;
  end if;

  -- El catálogo se reserva junto al inventario solo cuando ambos saldos coinciden.
  select id, stock_available, variant_type, coalesce(variant_stock, '{}'::jsonb)
  into v_catalog_id, v_catalog_available, v_catalog_variant_type, v_variant_stock
  from public.catalog_products
  where product_id = p_product_id
    and active = true
    and stock_available = v_product_available
  order by created_at desc
  limit 1
  for update;

  if not found then
    v_catalog_id := null;
  elsif v_catalog_variant_type = 'ring_size' then
    if v_size is null then
      v_catalog_id := null;
    else
      v_variant_available := coalesce((v_variant_stock ->> v_size)::integer, 0);
      select coalesce(sum(quantity), 0)::integer
      into v_reserved
      from public.catalog_reservations
      where catalog_product_id = v_catalog_id
        and expires_at > now()
        and variant_key = v_size;
      if v_variant_available - v_reserved < p_quantity then
        v_catalog_id := null;
      end if;
    end if;
  end if;

  if v_catalog_id is not null then
    select coalesce(sum(quantity), 0)::integer
    into v_reserved
    from public.catalog_reservations
    where catalog_product_id = v_catalog_id and expires_at > now();

    if v_catalog_available - v_reserved < p_quantity then
      v_catalog_id := null;
    end if;
  end if;

  insert into public.live_preassignments (
    live_session_id, live_product_event_id, product_id, customer_id,
    dictated_customer_name, quantity, status, ring_size, catalog_product_id, source
  )
  values (
    p_live_session_id, p_live_product_event_id, p_product_id, null,
    v_name, p_quantity, 'pending', v_size, v_catalog_id,
    case when v_catalog_id is null then 'inventario' else 'catalogo' end
  )
  returning id into v_preassignment_id;

  perform set_config('app.live_skip_catalog_sync', 'on', true);
  update public.products
  set stock_reserved = stock_reserved + p_quantity, updated_at = now()
  where id = p_product_id;

  if v_catalog_id is not null then
    update public.catalog_products
    set stock_available = stock_available - p_quantity,
        variant_stock = case
          when variant_type = 'ring_size' and v_size is not null
            then jsonb_set(
              coalesce(variant_stock, '{}'::jsonb),
              array[v_size],
              to_jsonb(coalesce((variant_stock ->> v_size)::integer, 0) - p_quantity),
              true
            )
          else variant_stock
        end
    where id = v_catalog_id;
  end if;

  return v_preassignment_id;
end;
$function$;

create or replace function public.get_live_product_events(p_live_session_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_result jsonb;
begin
  if not public.is_staff() then raise exception 'Usuario no autorizado'; end if;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', e.id,
      'product_id', e.product_id,
      'product_code', p.code,
      'product_name', p.name,
      'product_image_url', p.image_url,
      'price', p.price,
      'stock_available', p.stock_available,
      'shown_at', e.shown_at,
      'elapsed_seconds', e.elapsed_seconds,
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', lp.id,
          'dictated_customer_name', lp.dictated_customer_name,
          'customer_name', c.name,
          'quantity', lp.quantity,
          'ring_size', lp.ring_size,
          'status', lp.status
        ) order by lp.created_at asc)
        from public.live_preassignments lp
        left join public.customers c on c.id = lp.customer_id
        where lp.live_product_event_id = e.id
      ), '[]'::jsonb)
    ) order by e.shown_at desc
  ), '[]'::jsonb)
  into v_result
  from public.live_product_events e
  join public.products p on p.id = e.product_id
  where e.live_session_id = p_live_session_id;

  return v_result;
end;
$function$;

grant execute on function public.live_upsert_preassignment(uuid, uuid, uuid, text, integer, text) to authenticated;
grant execute on function public.get_live_product_events(uuid) to authenticated;
