import { DEFAULT_LOCALE, type SupportedLocale } from '../localization/locale';
import { ERROR_CODES, type ErrorCode } from './error-codes';

/**
 * The error catalog (plan 0004, sections 2 and 12).
 *
 * Maps each stable error code to a user readable message in every supported
 * locale (English and Spanish at minimum, more later). The exception filter looks
 * a message up here so the house envelope's `message` is already translated to the
 * request locale, and the frontend never has to know backend error codes to show
 * something readable.
 *
 * Messages may contain `{name}` style placeholders filled from a domain
 * exception's `messageArgs`.
 */
export const ERROR_CATALOG: Record<
  ErrorCode,
  Record<SupportedLocale, string>
> = {
  [ERROR_CODES.VALIDATION_FAILED]: {
    en: 'Some of the submitted values are invalid.',
    es: 'Algunos de los valores enviados no son válidos.',
  },
  [ERROR_CODES.UNAUTHORIZED]: {
    en: 'You need to sign in to do that.',
    es: 'Necesitas iniciar sesión para hacer eso.',
  },
  [ERROR_CODES.NOT_A_PARTICIPANT]: {
    en: 'You are no longer part of this shopping list.',
    es: 'Ya no formas parte de esta lista de la compra.',
  },
  [ERROR_CODES.PARTICIPANT_EXPIRED]: {
    en: 'Your access to this shopping list has ended. Ask the owner to add you.',
    es: 'Tu acceso a esta lista de la compra ha terminado. Pide que te añadan.',
  },
  [ERROR_CODES.FORBIDDEN]: {
    en: 'You do not have permission to do that.',
    es: 'No tienes permiso para hacer eso.',
  },
  [ERROR_CODES.NOT_FOUND]: {
    en: 'The requested resource was not found.',
    es: 'No se encontró el recurso solicitado.',
  },
  [ERROR_CODES.CONFLICT]: {
    en: 'That request conflicts with the current state.',
    es: 'Esa solicitud entra en conflicto con el estado actual.',
  },
  [ERROR_CODES.RATE_LIMITED]: {
    en: 'Too many requests. Please slow down and try again shortly.',
    es: 'Demasiadas solicitudes. Reduce el ritmo e inténtalo de nuevo en breve.',
  },
  // Phrased as a statement about the deployment rather than about the caller,
  // because the caller did nothing wrong (plan 0026, section 3.1).
  [ERROR_CODES.NOT_CONFIGURED]: {
    en: 'That sign in method is not available on this server.',
    es: 'Ese método de inicio de sesión no está disponible en este servidor.',
  },
  // Phrased as something that is being fixed rather than something to go and do,
  // because in the normal case the client has already started updating itself by
  // the time this is on screen (velista plan 0034, D9).
  [ERROR_CODES.CLIENT_TOO_OLD]: {
    en: 'This version of the app is out of date. It is updating itself now.',
    es: 'Esta versión de la aplicación está obsoleta. Se está actualizando ahora.',
  },
  // Phrased as a fact about the trip rather than as a failure of the tap, so the
  // shopper is told what is true instead of that something went wrong (plan
  // 0055, section 3.3).
  // Phrased about the basket rather than about adding, because more than one
  // write meets this state: plan 0055 refuses an add and plan 0056 refuses a
  // move of what is outstanding, in either direction. One code with one sentence
  // that is true of every one of them beats a sentence that is exact for the
  // first caller and wrong for the second.
  [ERROR_CODES.BASKET_FINISHED]: {
    en: 'This basket is finished, so it cannot be changed.',
    es: 'Esta cesta está terminada, así que no se puede modificar.',
  },
  // A fact about the basket, and what to do about it is implied: the shop was
  // chosen when the basket was started, so there is nothing to pick now.
  [ERROR_CODES.BASKET_SHOP_LOCKED]: {
    en: 'This basket was started at a shop, and that shop cannot be changed.',
    es: 'Esta cesta se empezó en una tienda, y esa tienda no se puede cambiar.',
  },
  // A fact about the row, so the client knows the buy belongs on the line the
  // row already shows (plan 0273).
  [ERROR_CODES.BASKET_LINE_ALREADY_IN_ROW]: {
    en: 'That list already has this product in the basket.',
    es: 'Esa lista ya tiene este producto en la cesta.',
  },
  // Facts about the row and the product, so the client stops offering the
  // buy for another list (plan 0273).
  [ERROR_CODES.BASKET_ROW_HAS_NO_PRODUCT]: {
    en: 'This row has no product, so it cannot be bought for another list.',
    es: 'Esta fila no tiene producto, así que no se puede comprar para otra lista.',
  },
  [ERROR_CODES.BASKET_PRODUCT_HAS_NO_NAME]: {
    en: 'This product has no name yet, so it cannot be added to that list.',
    es: 'Este producto aún no tiene nombre, así que no se puede añadir a esa lista.',
  },
  // Says where the change can be made, because the basket never reopens an
  // approval (plan 0283).
  [ERROR_CODES.BASKET_ROW_SUPERMARKET_LOCKED]: {
    en: 'This line needs approval again if it changes. Change the supermarket from the list.',
    es: 'Si cambia, esta línea necesita aprobarse otra vez. Cambia el supermercado desde la lista.',
  },
  // Says what to do, because the person did nothing wrong and the same tap a
  // moment later is the fix (plan 0273, amended on 2026-11-22).
  [ERROR_CODES.CATALOG_UNAVAILABLE]: {
    en: 'We could not reach the product catalog just now. Please try again.',
    es: 'Ahora mismo no hemos podido consultar el catálogo de productos. Inténtalo de nuevo.',
  },
  // It carries its number in the message rather than only in a code, because
  // the client's job is to say it: "somebody else moved this, it is 3 now" is
  // actionable and "that failed" is not (plan 0057, section 5).
  [ERROR_CODES.STALE_QUANTITY]: {
    en: 'Somebody else changed this while you were looking at it. It is {current} now.',
    es: 'Alguien más cambió esto mientras lo mirabas. Ahora es {current}.',
  },
  // Phrased about the account rather than about the request, and it says how the
  // state ends, because the two things an operator needs are "waiting is what
  // clears this" and "somebody with the server can clear it sooner". Distinct in
  // wording from `rate_limited` above for the same reason it is distinct in
  // code: one is answered by slowing down and the other is not.
  [ERROR_CODES.ACCOUNT_LOCKED]: {
    en: 'This account is locked after too many failed sign in attempts. It unlocks on its own once the window passes, or sooner if an administrator clears it on the server.',
    es: 'Esta cuenta está bloqueada tras demasiados intentos fallidos de inicio de sesión. Se desbloquea sola cuando pase el periodo, o antes si un administrador la desbloquea en el servidor.',
  },
  // Both of these are back office sentences, so they say what the operator does
  // next rather than only that something failed (plan 0097, sections 6.1, 6.2).
  [ERROR_CODES.POSTAL_CODE_UNKNOWN]: {
    en: 'We do not hold that postal code, so it is probably a typo.',
    es: 'No tenemos ese código postal, así que probablemente sea una errata.',
  },
  [ERROR_CODES.RUN_IN_PROGRESS]: {
    en: 'This postal code is being discovered right now. Wait for that run to finish.',
    es: 'Este código postal se está descubriendo ahora mismo. Espera a que termine esa ejecución.',
  },
  // A rename onto a name the list already holds (plan 0112, section 7). The first
  // names the other line, because the person is being asked a question about it.
  [ERROR_CODES.LINE_MERGE_REQUIRED]: {
    en: 'This list already has a line called "{content}". Confirm to merge the two lines into one.',
    es: 'Esta lista ya tiene una línea llamada "{content}". Confirma para unir las dos líneas en una.',
  },
  [ERROR_CODES.LINE_MERGE_NEEDS_APPROVAL]: {
    en: 'That name belongs to an approved line. Only somebody who can approve lines can merge a pending line into it.',
    es: 'Ese nombre pertenece a una línea aprobada. Solo quien puede aprobar líneas puede unir una línea pendiente con ella.',
  },
  [ERROR_CODES.LINE_MERGE_TOO_MANY_PRODUCTS]: {
    en: 'Together these two lines would hold more than {max} products, so they cannot be merged.',
    es: 'Juntas, estas dos líneas tendrían más de {max} productos, así que no se pueden unir.',
  },
  // An add of a name that is already on the list (plan 0228; plan 0300). It
  // says what to do next, because the person is being asked to choose.
  [ERROR_CODES.LINE_ADD_NEEDS_CHOICE]: {
    en: 'This list already has a line called "{content}". Choose the line to add to, or add a new line.',
    es: 'Esta lista ya tiene una línea llamada "{content}". Elige la línea a la que sumar, o añade una línea nueva.',
  },
  [ERROR_CODES.LINE_CATEGORY_TAKEN]: {
    en: 'This list already has a line called "{content}" in that category.',
    es: 'Esta lista ya tiene una línea llamada "{content}" en esa categoría.',
  },
  // The three unit refusals (plan 0246). Each says what is true of the line,
  // so the person knows what to send instead.
  [ERROR_CODES.LINE_UNIT_MISMATCH]: {
    en: 'This line counts in another unit now. Look at it again and change the amount there.',
    es: 'Esta línea cuenta ahora en otra unidad. Vuelve a mirarla y cambia la cantidad ahí.',
  },
  [ERROR_CODES.LINE_UNIT_DIFFERS]: {
    en: 'These two lines count in different units, so they cannot be merged.',
    es: 'Estas dos líneas cuentan en unidades distintas, así que no se pueden unir.',
  },
  [ERROR_CODES.LINE_UNIT_NOT_OFFERED]: {
    en: 'The products of this line cannot be counted in that unit.',
    es: 'Los productos de esta línea no se pueden contar en esa unidad.',
  },
  // The brand registry's two refusals (plan 0115, section 5.3). Both name what
  // to do rather than what failed: type a real word, or open the brand that
  // already holds the key.
  [ERROR_CODES.BRAND_LABEL_EMPTY]: {
    en: 'The label needs at least one letter or digit.',
    es: 'La etiqueta necesita al menos una letra o un dígito.',
  },
  [ERROR_CODES.BRAND_KEY_TAKEN]: {
    en: 'A brand with this key already exists.',
    es: 'Ya existe una marca con esta clave.',
  },
  // The three refusals of the one level rule (plan 0124, sections 2 and 3).
  // Each says what the registry believes rather than what the statement did, so
  // the sentence still reads when the back office shows it on its own.
  [ERROR_CODES.BRAND_LINK_TO_SELF]: {
    en: 'A brand is already itself, so it cannot be a spelling of itself.',
    es: 'Una marca ya es ella misma, así que no puede ser una grafía de sí misma.',
  },
  [ERROR_CODES.BRAND_LINK_TOO_DEEP]: {
    en: 'A spelling points at one brand, and that brand points at nothing.',
    es: 'Una grafía apunta a una marca, y esa marca no apunta a ninguna.',
  },
  [ERROR_CODES.BRAND_LINK_OWNS_NO_CHAIN]: {
    en: 'A brand that is a spelling of another owns no private label chain. The chain belongs to the brand it points at.',
    es: 'Una marca que es la grafía de otra no tiene cadena de marca blanca. La cadena pertenece a la marca a la que apunta.',
  },
  [ERROR_CODES.BRAND_NOT_LINKED]: {
    en: 'Only a spelling linked to another brand can be deleted.',
    es: 'Solo se puede borrar una grafía enlazada a otra marca.',
  },
  [ERROR_CODES.BRAND_LINK_KEEPS_KEY]: {
    en: 'A spelling of another brand keeps its key. Register the other spelling as its own brand.',
    es: 'La grafía de otra marca conserva su clave. Registra la otra grafía como una marca propia.',
  },
  // The homonym's one refusal of its own (plan 0178).
  [ERROR_CODES.BRAND_HOMONYM_IS_OWN_KEY]: {
    en: 'That printed name is already this brand’s own key. A homonym is a printed name that belongs to another brand too.',
    es: 'Ese nombre impreso ya es la clave de esta marca. Un homónimo es un nombre impreso que también pertenece a otra marca.',
  },
  // The delete's one refusal. It says what to do first, because the counts in
  // `details` say how much of it there is.
  [ERROR_CODES.BRAND_IN_USE]: {
    en: 'This brand cannot be deleted while products hold it or spellings are linked to it. Move them first.',
    es: 'Esta marca no se puede borrar mientras haya productos que la tengan o grafías enlazadas a ella. Muévelos primero.',
  },
  // The three refusals of the places queue (plan 0152).
  [ERROR_CODES.PLACE_ALREADY_IMPORTED]: {
    en: 'That place is already imported into the catalog.',
    es: 'Ese lugar ya está importado en el catálogo.',
  },
  [ERROR_CODES.PLACE_MATCHES_LOCATION]: {
    en: 'The catalog already holds a shop that may be this place. Link it, or create a new shop anyway.',
    es: 'El catálogo ya tiene una tienda que puede ser este lugar. Enlázala o crea una tienda nueva de todos modos.',
  },
  // The one question a link asks (plan 0193).
  [ERROR_CODES.PLACE_NAMES_ANOTHER_CHAIN]: {
    en: 'That place names another chain than the shop belongs to. Link it anyway only if they are the same shop.',
    es: 'Ese lugar nombra una cadena distinta de la cadena de la tienda. Enlázalo de todos modos solo si son la misma tienda.',
  },
  [ERROR_CODES.SCOPE_NOT_FOUND]: {
    en: 'The chain has no price scope with the key this place declares. Create that scope first.',
    es: 'La cadena no tiene un ámbito de precios con la clave que declara este lugar. Crea ese ámbito primero.',
  },
  // The four rules of the category tree, and the reference that names nothing
  // (plan 0166). Each says what the tree allows, so the sentence still reads
  // when the back office shows it on its own.
  [ERROR_CODES.CATEGORY_TOO_DEEP]: {
    en: 'Categories have two levels. A category inside another cannot hold categories of its own.',
    es: 'Las categorías tienen dos niveles. Una categoría dentro de otra no puede contener categorías propias.',
  },
  [ERROR_CODES.CATEGORY_NOT_A_LEAF]: {
    en: 'A product goes in a category inside another, never in a top level category.',
    es: 'Un producto va en una categoría dentro de otra, nunca en una categoría principal.',
  },
  [ERROR_CODES.ITEM_NEEDS_A_CATEGORY]: {
    en: 'A product needs at least one category.',
    es: 'Un producto necesita al menos una categoría.',
  },
  [ERROR_CODES.ITEM_EAN_INVALID]: {
    en: 'That EAN is not a real barcode. Write the 8, 12, 13 or 14 digits printed under the bars, or leave it empty. A code that starts with 2 belongs to one shop and is not accepted.',
    es: 'Ese EAN no es un código de barras real. Escribe los 8, 12, 13 o 14 dígitos impresos bajo las barras, o déjalo vacío. Un código que empieza por 2 es de una sola tienda y no se acepta.',
  },
  [ERROR_CODES.ITEM_EAN_HELD]: {
    en: 'Another product already holds that barcode. A barcode names one product: bind onto that product, or take the barcode off it first.',
    es: 'Otro producto ya tiene ese código de barras. Un código de barras nombra un solo producto: enlaza con ese producto o quítale antes el código.',
  },
  [ERROR_CODES.ITEM_EXPECTATION_FAILED]: {
    en: 'A product no longer holds what this edit expected. Read it again and decide whether the edit still holds. Nothing was written.',
    es: 'Un producto ya no tiene lo que esta edición esperaba. Vuelve a leerlo y decide si la edición sigue siendo válida. No se ha escrito nada.',
  },
  [ERROR_CODES.BRAND_UNREGISTERED]: {
    en: 'The brand registry does not hold one or more of these brands. Register them, or link them to the brand they spell, before writing the products.',
    es: 'El registro de marcas no tiene una o más de estas marcas. Regístralas, o enlázalas con la marca que escriben, antes de guardar los productos.',
  },
  [ERROR_CODES.ITEM_UNIT_NOT_BASE]: {
    en: 'A product is stored in a base unit: a volume in millilitres and a count in units. Send the unit and the size it becomes.',
    es: 'Un producto se guarda en una unidad base: un volumen en mililitros y un recuento en unidades. Envía la unidad y el tamaño en que se convierte.',
  },
  [ERROR_CODES.ITEM_KILOGRAM_HAS_SIZE]: {
    en: 'A product sold by the kilo has no size. Clear the size, or store the weight in grams.',
    es: 'Un producto que se vende por kilo no tiene tamaño. Quita el tamaño o guarda el peso en gramos.',
  },
  [ERROR_CODES.ITEM_APPROX_WEIGHT_BESIDE_SIZE]: {
    en: 'A product has a fixed size or an approximate weight, never both, and a weight is above zero. Clear one of the two.',
    es: 'Un producto tiene un tamaño fijo o un peso aproximado, nunca los dos, y el peso es mayor que cero. Quita uno de los dos.',
  },
  [ERROR_CODES.ITEM_QUANTITY_STEP_NOT_ALLOWED]: {
    en: 'Only a product sold by the kilo has a step, and the step is one of the allowed steps. Choose an allowed step, or clear the step.',
    es: 'Solo un producto que se vende por kilo tiene un paso, y el paso es uno de los permitidos. Elige un paso permitido o quita el paso.',
  },
  [ERROR_CODES.ITEM_PIECE_COUNT_NOT_ALLOWED]: {
    en: 'Only a product with a fixed size in grams or millilitres has a piece count, from 2 to 10000 and above its pack count. Correct the count, or clear it.',
    es: 'Solo un producto con un tamaño fijo en gramos o mililitros tiene un número de piezas, de 2 a 10000 y mayor que el número de unidades del pack. Corrige el número o quítalo.',
  },
  [ERROR_CODES.ITEM_MERGED]: {
    en: 'This product was merged into another one. Work on the product it was merged into.',
    es: 'Este producto se fusionó con otro. Trabaja con el producto con el que se fusionó.',
  },
  [ERROR_CODES.ITEM_MERGE_TWO_ARTICLES_ONE_CHAIN]: {
    en: 'Both products are sold by the same chain, so the merged product would hold two articles of that chain. Allow a second article to merge them anyway.',
    es: 'La misma cadena vende los dos productos, así que el producto fusionado tendría dos artículos de esa cadena. Permite un segundo artículo para fusionarlos igualmente.',
  },
  [ERROR_CODES.ITEM_MERGE_FORMAT_DIFFERS]: {
    en: 'The two products have a different size, unit or approximate weight, so they are two products. Allow the format difference to merge them anyway.',
    es: 'Los dos productos tienen un tamaño, una unidad o un peso aproximado distintos, así que son dos productos. Permite la diferencia de formato para fusionarlos igualmente.',
  },
  [ERROR_CODES.ITEM_IN_USE]: {
    en: 'Prices, queue rows, shopping lists or other products still name this product. Merge it into the product that replaces it instead.',
    es: 'Hay precios, filas de la cola, listas de la compra u otros productos que todavía nombran este producto. Fusiónalo con el producto que lo sustituye.',
  },
  [ERROR_CODES.CATEGORY_IN_USE]: {
    en: 'This category still holds categories or products, or a shop section covers it. Move them, or take it off the section, before deleting it.',
    es: 'Esta categoría todavía contiene categorías o productos, o la cubre una sección de una tienda. Muévelos, o quítala de la sección, antes de borrarla.',
  },
  [ERROR_CODES.CATEGORY_NOT_FOUND]: {
    en: 'That category does not exist.',
    es: 'Esa categoría no existe.',
  },
  // Shop sections (plan 0167).
  [ERROR_CODES.SECTION_NOT_FOUND]: {
    en: 'That section does not exist.',
    es: 'Esa sección no existe.',
  },
  [ERROR_CODES.SECTION_OF_ANOTHER_SHOP]: {
    en: 'A section belongs to one shop. The order of a shop can only hold its own sections.',
    es: 'Una sección pertenece a una sola tienda. El orden de una tienda solo puede contener sus propias secciones.',
  },
  [ERROR_CODES.SECTION_SLUG_TAKEN]: {
    en: 'This shop already has a section with that slug.',
    es: 'Esta tienda ya tiene una sección con ese identificador.',
  },
  // One shop for each external reference (plan 0195).
  [ERROR_CODES.LOCATION_EXTERNAL_REF_TAKEN]: {
    en: 'Another shop already holds that external reference. A reference names one shop: use that shop, or take the reference off it first.',
    es: 'Otra tienda ya tiene esa referencia externa. Una referencia nombra una sola tienda: usa esa tienda o quítale antes la referencia.',
  },
  // The catalog read at one shop (plan 0170).
  [ERROR_CODES.CATALOG_LOCATION_EXCLUSIVE]: {
    en: 'A read at one shop is priced at that shop and lists its chain alone. Send the shop without other scopes, places, profiles or chains.',
    es: 'Una consulta en una tienda usa los precios de esa tienda y solo lista su cadena. Envía la tienda sin otros ámbitos, lugares, perfiles ni cadenas.',
  },
  [ERROR_CODES.SUPERMARKET_LOCATION_NOT_FOUND]: {
    en: 'That shop does not exist.',
    es: 'Esa tienda no existe.',
  },
  [ERROR_CODES.PERMISSION_REQUIRED]: {
    en: 'Your account is not allowed to do that.',
    es: 'Tu cuenta no tiene permiso para hacer eso.',
  },
  [ERROR_CODES.GUEST_HAS_NO_ROLES]: {
    en: 'A guest account cannot hold a role. Grant it once the account is registered.',
    es: 'Una cuenta de invitado no puede tener roles. Asígnalos cuando la cuenta esté registrada.',
  },
  [ERROR_CODES.WALK_CHANGED]: {
    en: 'This walk was saved from somewhere else. Reload it and try again.',
    es: 'Este recorrido se guardó desde otro sitio. Vuelve a cargarlo e inténtalo de nuevo.',
  },
  [ERROR_CODES.SHOP_MAP_INVALID]: {
    en: 'That change would leave the shop map in a state it cannot be saved in.',
    es: 'Ese cambio dejaría el mapa de la tienda en un estado que no se puede guardar.',
  },
  [ERROR_CODES.SHOP_MAP_TOO_LARGE]: {
    en: 'That save is too large to store.',
    es: 'Ese guardado es demasiado grande para almacenarlo.',
  },
  // Support sessions (plan 0194). An operator reads the first and the last
  // two. The person never sees any of them.
  [ERROR_CODES.IMPERSONATION_DISABLED]: {
    en: 'Support sessions are switched off on this server.',
    es: 'Las sesiones de soporte están desactivadas en este servidor.',
  },
  [ERROR_CODES.IMPERSONATION_CODE_INVALID]: {
    en: 'That support link is no longer valid. Start the session again.',
    es: 'Ese enlace de soporte ya no es válido. Inicia la sesión de nuevo.',
  },
  [ERROR_CODES.IMPERSONATION_ENDED]: {
    en: 'This support session has ended.',
    es: 'Esta sesión de soporte ha terminado.',
  },
  [ERROR_CODES.IMPERSONATION_NOT_ALLOWED]: {
    en: 'A support session cannot do that. Only the owner of the account can.',
    es: 'Una sesión de soporte no puede hacer eso. Solo puede la persona dueña de la cuenta.',
  },
  [ERROR_CODES.NOT_IMPERSONATING]: {
    en: 'This is not a support session.',
    es: 'Esta no es una sesión de soporte.',
  },
  // A reset grant (plan 0210). The person reads the first, an operator the
  // other two.
  [ERROR_CODES.RECOVERY_OTHER_ACCOUNT]: {
    en: 'This link belongs to another account than the one signed in here. Sign out of this one to use it.',
    es: 'Este enlace es de otra cuenta distinta de la que tiene la sesión abierta aquí. Cierra esta sesión para usarlo.',
  },
  [ERROR_CODES.RECOVERY_NEEDS_EMAIL]: {
    en: 'This account has no email address, so it has no password to reset.',
    es: 'Esta cuenta no tiene correo, así que no tiene contraseña que restablecer.',
  },
  [ERROR_CODES.RECOVERY_NEEDS_PASSWORD]: {
    en: 'This account signs in with Google and has no password to reset.',
    es: 'Esta cuenta entra con Google y no tiene contraseña que restablecer.',
  },
  // The Terms (plan 0231, section 4.3). Velista plan 0173 may word its own
  // copy; these are what a client without its own sentence shows.
  [ERROR_CODES.TERMS_VERSION_STALE]: {
    en: 'The Terms changed while this page was open. Read the new version and accept it to continue.',
    es: 'Los Términos han cambiado mientras tenías esta página abierta. Lee la nueva versión y acéptala para continuar.',
  },
  [ERROR_CODES.TERMS_ACCEPTANCE_MISSING]: {
    en: 'Accept the Terms to continue.',
    es: 'Acepta los Términos para continuar.',
  },
  // Google sign in from the Android app (plan 0238). The first says nothing
  // about which check failed (decision D4). The app never shows the second:
  // a silent attempt that meets it shows the Google button instead.
  [ERROR_CODES.INVALID_GOOGLE_TOKEN]: {
    en: 'Google sign in did not work. Please try again.',
    es: 'No se ha podido entrar con Google. Inténtalo de nuevo.',
  },
  [ERROR_CODES.GOOGLE_SIGN_IN_NEEDS_CONSENT]: {
    en: 'Choose your Google account to continue.',
    es: 'Elige tu cuenta de Google para continuar.',
  },
  // The sentence a client without its own reads (plan 0234, section 8.1). The
  // assistant names one of the variants below in `messageArgs.variant`, and
  // this one is what is left when it names none.
  [ERROR_CODES.ASSISTANT_ALLOWANCE_REACHED]: {
    en: 'The assistant is not available for now. It will be back later.',
    es: 'El asistente no está disponible por ahora. Volverá a estarlo más tarde.',
  },
  [ERROR_CODES.PRICE_NOT_REFRESHABLE]: {
    en: 'The price of this product cannot be refreshed here right now.',
    es: 'Ahora mismo no se puede actualizar el precio de este producto aquí.',
  },
  [ERROR_CODES.INVITE_LINK_NOT_WORKING]: {
    en: 'This invite link no longer works.',
    es: 'Este enlace de invitación ya no funciona.',
  },
  [ERROR_CODES.INVITE_LINK_LIMIT_BELOW_USES]: {
    en: 'The limit must be more than the number of people who already used this link.',
    es: 'El límite tiene que ser mayor que el número de personas que ya usaron este enlace.',
  },
  [ERROR_CODES.INVITE_LINK_NOT_FOUND]: {
    en: 'This invite link no longer works.',
    es: 'Este enlace de invitación ya no funciona.',
  },
  [ERROR_CODES.INTERNAL]: {
    en: 'Something went wrong on our side. Please try again.',
    es: 'Algo salió mal de nuestro lado. Inténtalo de nuevo.',
  },
};

/**
 * The variant of `line_unit_differs` an add names (plan 0260, the owner's
 * ruling of 2026-11-12). The code's own sentence is the merge's.
 */
export const LINE_UNIT_DIFFERS_ADD_VARIANT = 'add';

/**
 * Codes whose sentence depends on which case refused, picked by
 * `messageArgs.variant` (plan 0234, section 8.1). A variant this map does not
 * hold falls back to the code's own sentence in {@link ERROR_CATALOG}.
 *
 * The deployment's sentences say the assistant is resting and never that a
 * budget ran out: the ceiling is the operator's fact, not the person's.
 */
export const ERROR_CATALOG_VARIANTS: Partial<
  Record<ErrorCode, Record<string, Record<SupportedLocale, string>>>
> = {
  [ERROR_CODES.ASSISTANT_ALLOWANCE_REACHED]: {
    'user.day': {
      en: "You have used today's assistant allowance. It is back at {time}.",
      es: 'Has usado el asistente todo lo que permite hoy. Vuelve a estar disponible a las {time}.',
    },
    'user.month': {
      en: "You have used this month's assistant allowance. It is back on {time}.",
      es: 'Has usado el asistente todo lo que permite este mes. Vuelve a estar disponible el {time}.',
    },
    'deployment.day': {
      en: 'The assistant is resting for now. It is back at {time}.',
      es: 'El asistente está descansando. Vuelve a estar disponible a las {time}.',
    },
    'deployment.month': {
      en: 'The assistant is resting for now. It is back on {time}.',
      es: 'El asistente está descansando. Vuelve a estar disponible el {time}.',
    },
  },
  // An add met the product only on a line of another unit (plan 0260). It
  // says what happened and what to do, naming the line.
  [ERROR_CODES.LINE_UNIT_DIFFERS]: {
    [LINE_UNIT_DIFFERS_ADD_VARIANT]: {
      en: '"{content}" is already on this list in another unit. Change the amount on that line.',
      es: '"{content}" ya está en esta lista en otra unidad. Cambia la cantidad en esa línea.',
    },
  },
};

/** Substitutes `{key}` placeholders from `args`, leaving unknown ones intact. */
function interpolate(
  template: string,
  args?: Record<string, string | number>
): string {
  if (!args) {
    return template;
  }
  return template.replace(/\{(\w+)\}/g, (match, key) =>
    key in args ? String(args[key]) : match
  );
}

/**
 * Resolves the localized message for a code, falling back to the default locale
 * when the requested one is missing, then interpolating any message arguments.
 */
export function resolveErrorMessage(
  code: ErrorCode,
  locale: SupportedLocale = DEFAULT_LOCALE,
  args?: Record<string, string | number>
): string {
  const variant =
    typeof args?.['variant'] === 'string'
      ? ERROR_CATALOG_VARIANTS[code]?.[args['variant']]
      : undefined;
  const byLocale =
    variant ?? ERROR_CATALOG[code] ?? ERROR_CATALOG[ERROR_CODES.INTERNAL];
  const template = byLocale[locale] ?? byLocale[DEFAULT_LOCALE];
  return interpolate(template, args);
}
