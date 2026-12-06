# Aislamiento de líneas

Una línea SaaS es una referencia administrativa estable a un `phone_number_id` de Meta inequívocamente asociado a un tenant y a su WABA. La reserva SaaS continúa al desactivar. Se impiden referencias cruzadas tanto en los procedimientos SQL como en las claves foráneas. El número visible no es una clave de enrutamiento.

`whatsapp_lines` permite varios registros y limita los **activos**. Un cambio de predeterminada serializa las escrituras de configuración con la misma barrera de tenant y se respalda por un índice único parcial. Desactivar limpia la predeterminación, libera cuota, no transfiere propiedad y no borra el registro.

Ni el resolver ni un canal existente utilizan la línea predeterminada como fallback. No hay unión con conversaciones, tickets o agentes en SaaS. El código legacy conserva `CommunicationLine` y sus reglas actuales; el alcance de la reserva global de ID es el esquema SaaS, no dos almacenes aún no reconciliados.
