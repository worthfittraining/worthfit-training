'use client'

import { useUser } from '@clerk/nextjs'
import { useState, useRef, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import PlanGate from '@/app/components/PlanGate'

/** Returns local date string YYYY-MM-DD — avoids UTC off-by-one for US users logging at night */
function localDateString(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const MEAL_SLOTS = ['breakfast', 'lunch', 'dinner', 'snack', 'dessert']
const UNITS = ['g', 'oz', 'lbs', 'ml', 'cup', 'tbsp', 'tsp', 'serving']

type SearchResult = {
  name: string
  serving: string
  calories: number
  protein_g: number
  carbs_g: number
  fat_g: number
  fiber_g: number
  cal_per_100g: number
  protein_per_100g: number
  carbs_per_100g: number
  fat_per_100g: number
  fiber_per_100g: number
}

type Ingredient = {
  id: string
  food: SearchResult
  qty: number
  unit: string
  isManual?: boolean
}

// Compact storage format for saved ingredient lists (keeps the Saved_Recipes field small)
type PackedIngredient = [string, string, number, number, number, number, number, number, number, number, number, number, number, string, 0 | 1]

function packIngredient(i: Ingredient): PackedIngredient {
  const f = i.food
  return [f.name, f.serving, f.calories, f.protein_g, f.carbs_g, f.fat_g, f.fiber_g,
    f.cal_per_100g, f.protein_per_100g, f.carbs_per_100g, f.fat_per_100g, f.fiber_per_100g,
    i.qty, i.unit, i.isManual ? 1 : 0]
}

function unpackIngredient(p: PackedIngredient): Ingredient {
  return {
    id: crypto.randomUUID(),
    food: {
      name: p[0], serving: p[1], calories: p[2], protein_g: p[3], carbs_g: p[4], fat_g: p[5], fiber_g: p[6],
      cal_per_100g: p[7], protein_per_100g: p[8], carbs_per_100g: p[9], fat_per_100g: p[10], fiber_per_100g: p[11],
    },
    qty: p[12],
    unit: p[13],
    isManual: p[14] === 1,
  }
}

function calcIngredientMacros(food: SearchResult, qty: number, unit: string) {
  if (!qty || qty <= 0) return { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0, fiber_g: 0 }
  let grams = qty
  if (unit === 'oz') grams = qty * 28.35
  else if (unit === 'lbs') grams = qty * 453.6
  else if (unit === 'ml') grams = qty
  else if (unit === 'cup') grams = qty * 240
  else if (unit === 'tbsp') grams = qty * 15
  else if (unit === 'tsp') grams = qty * 5
  else if (unit === 'serving') {
    return {
      calories: Math.round(food.calories * qty),
      protein_g: Math.round(food.protein_g * qty * 10) / 10,
      carbs_g: Math.round(food.carbs_g * qty * 10) / 10,
      fat_g: Math.round(food.fat_g * qty * 10) / 10,
      fiber_g: Math.round(food.fiber_g * qty * 10) / 10,
    }
  }
  const factor = grams / 100
  return {
    calories: Math.round(food.cal_per_100g * factor),
    protein_g: Math.round(food.protein_per_100g * factor * 10) / 10,
    carbs_g: Math.round(food.carbs_per_100g * factor * 10) / 10,
    fat_g: Math.round(food.fat_per_100g * factor * 10) / 10,
    fiber_g: Math.round(food.fiber_per_100g * factor * 10) / 10,
  }
}

export default function RecipePage() {
  const { user } = useUser()
  const router = useRouter()

  const [recipeName, setRecipeName] = useState('')
  const [ingredients, setIngredients] = useState<Ingredient[]>([])
  const [totalServings, setTotalServings] = useState('4')
  const [servingsEaten, setServingsEaten] = useState('1')
  const [mealSlot, setMealSlot] = useState('lunch')
  const [saving, setSaving] = useState(false)
  // When editing an existing saved recipe, this holds its original name
  const [editName, setEditName] = useState<string | null>(null)
  const [editLoading, setEditLoading] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)

  // Load a saved recipe for editing when opened via /log/recipe?edit=NAME
  const userEmail = user?.primaryEmailAddress?.emailAddress
  useEffect(() => {
    if (!userEmail || editName) return
    const wanted = new URLSearchParams(window.location.search).get('edit')
    if (!wanted) return
    setEditLoading(true)
    fetch(`/api/recipes?email=${encodeURIComponent(userEmail)}`)
      .then(r => r.json())
      .then(data => {
        const rec = (data.recipes || []).find((r: { name: string }) => r.name.toLowerCase() === wanted.toLowerCase())
        if (!rec) { setEditError('Could not find that recipe.'); return }
        setEditName(rec.name)
        setRecipeName(rec.name)
        setTotalServings(String(rec.servings || 1))
        if (Array.isArray(rec.ingredients)) setIngredients(rec.ingredients.map(unpackIngredient))
      })
      .catch(() => setEditError('Could not load that recipe.'))
      .finally(() => setEditLoading(false))
  }, [userEmail, editName])

  // Search state
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<SearchResult[]>([])
  const [searching, setSearching] = useState(false)
  const [showSearch, setShowSearch] = useState(false)

  // Manual ingredient state
  const [manualMode, setManualMode] = useState(false)
  const [manualIngredient, setManualIngredient] = useState({ name: '', calories: '', protein_g: '', carbs_g: '', fat_g: '', fiber_g: '' })

  // Barcode scanner state
  const [showBarcode, setShowBarcode] = useState(false)
  const [barcodeError, setBarcodeError] = useState<string | null>(null)
  const [barcodeLoading, setBarcodeLoading] = useState(false)
  const barcodeVideoRef = useRef<HTMLVideoElement>(null)
  const barcodeControlsRef = useRef<any>(null) // eslint-disable-line @typescript-eslint/no-explicit-any

  // Stop scanner when showBarcode is hidden
  useEffect(() => {
    if (!showBarcode && barcodeControlsRef.current) {
      try { barcodeControlsRef.current.stop() } catch {}
      barcodeControlsRef.current = null
    }
  }, [showBarcode])

  // Called DIRECTLY from the barcode button click — iOS Safari requires getUserMedia
  // to be called synchronously within a user gesture, not deferred via useEffect
  async function startBarcodeScanner() {
    setBarcodeError(null)
    setShowBarcode(true)
    // Video element is always mounted (just hidden), so ref is always valid
    if (!barcodeVideoRef.current) { setBarcodeError('Camera failed to initialize. Please try again.'); return }
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        setBarcodeError('Camera not supported in this browser.')
        return
      }
      const streamOrTimeout = await Promise.race([
        navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('CameraTimeout')), 8000)
        ),
      ])
      const stream = streamOrTimeout as MediaStream
      const video = barcodeVideoRef.current
      video.playsInline = true
      video.muted = true
      video.srcObject = stream
      try {
        await Promise.race([video.play(), new Promise<void>(r => setTimeout(r, 3000))])
      } catch { /* muted video autoplay — ignore */ }

      // @ts-ignore
      const { BrowserMultiFormatReader } = await import('@zxing/browser')
      const reader = new BrowserMultiFormatReader()
      let active = true
      const controls = await reader.decodeFromStream(stream, video, async (result: any, _err: any, ctrl: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
        if (!active || !result) return
        active = false
        ctrl.stop()
        barcodeControlsRef.current = null
        setBarcodeLoading(true)
        try {
          const res = await fetch(`/api/barcode?code=${result.getText()}`)
          if (res.status === 404) { setBarcodeError('Product not found — try searching manually'); setBarcodeLoading(false); return }
          const food = await res.json()
          const servingG = food.serving_size_g || 100
          const sr: SearchResult = {
            name: food.name,
            serving: food.serving_size_g ? `${food.serving_size_g}g` : '100g',
            calories: Math.round(food.calories_per_100g * servingG / 100),
            protein_g: Math.round(food.protein_per_100g * servingG / 100 * 10) / 10,
            carbs_g: Math.round(food.carbs_per_100g * servingG / 100 * 10) / 10,
            fat_g: Math.round(food.fat_per_100g * servingG / 100 * 10) / 10,
            fiber_g: Math.round((food.fiber_per_100g || 0) * servingG / 100 * 10) / 10,
            cal_per_100g: food.calories_per_100g,
            protein_per_100g: food.protein_per_100g,
            carbs_per_100g: food.carbs_per_100g,
            fat_per_100g: food.fat_per_100g,
            fiber_per_100g: food.fiber_per_100g || 0,
          }
          addIngredient(sr)
          setShowBarcode(false)
        } catch {
          setBarcodeError('Error looking up barcode')
        } finally {
          setBarcodeLoading(false)
        }
      })
      barcodeControlsRef.current = { stop: () => { active = false; try { controls.stop() } catch {} } }
    } catch (err: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
      if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        setBarcodeError('Camera access denied — go to Settings → Safari → Camera → Allow, then try again.')
      } else if (err.message === 'CameraTimeout') {
        setBarcodeError('Camera took too long to open. Try opening nutritionbynali.com directly in Safari.')
      } else {
        setBarcodeError('Camera not available. Please allow camera access and try again.')
      }
    }
  }

  async function handleSearch() {
    if (!searchQuery.trim()) return
    setSearching(true)
    try {
      const res = await fetch(`/api/food-search?q=${encodeURIComponent(searchQuery)}`)
      const data = await res.json()
      setSearchResults(data.results || [])
    } catch {
      setSearchResults([])
    } finally {
      setSearching(false)
    }
  }

  function addIngredient(food: SearchResult) {
    setIngredients(prev => [...prev, {
      id: crypto.randomUUID(),
      food,
      qty: 1,
      unit: 'serving',
    }])
    setSearchQuery('')
    setSearchResults([])
    setShowSearch(false)
  }

  function addManualIngredient() {
    if (!manualIngredient.name) return
    const cal = Number(manualIngredient.calories) || 0
    const protein = Number(manualIngredient.protein_g) || 0
    const carbs = Number(manualIngredient.carbs_g) || 0
    const fat = Number(manualIngredient.fat_g) || 0
    const fiber = Number(manualIngredient.fiber_g) || 0
    const fakeFood: SearchResult = {
      name: manualIngredient.name,
      serving: '1 serving',
      calories: cal,
      protein_g: protein,
      carbs_g: carbs,
      fat_g: fat,
      fiber_g: fiber,
      // Per-100g fields are meaningless for manual entries (no weight info) —
      // set to 0 so any weight-unit calculation returns 0 rather than wrong values
      cal_per_100g: 0,
      protein_per_100g: 0,
      carbs_per_100g: 0,
      fat_per_100g: 0,
      fiber_per_100g: 0,
    }
    // Mark as manual so the ingredient row locks unit to 'serving'
    setIngredients(prev => [...prev, {
      id: crypto.randomUUID(),
      food: fakeFood,
      qty: 1,
      unit: 'serving',
      isManual: true,
    }])
    setSearchQuery('')
    setSearchResults([])
    setShowSearch(false)
    setManualIngredient({ name: '', calories: '', protein_g: '', carbs_g: '', fat_g: '', fiber_g: '' })
    setManualMode(false)
  }

  function updateIngredient(id: string, field: 'qty' | 'unit', value: string | number) {
    setIngredients(prev => prev.map(i => i.id === id ? { ...i, [field]: value } : i))
  }

  function removeIngredient(id: string) {
    setIngredients(prev => prev.filter(i => i.id !== id))
  }

  // Total macros for the whole recipe
  const rawTotals = ingredients.reduce((acc, ing) => {
    const m = calcIngredientMacros(ing.food, ing.qty, ing.unit)
    return {
      calories: acc.calories + m.calories,
      protein_g: acc.protein_g + m.protein_g,
      carbs_g: acc.carbs_g + m.carbs_g,
      fat_g: acc.fat_g + m.fat_g,
      fiber_g: acc.fiber_g + m.fiber_g,
    }
  }, { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0, fiber_g: 0 })
  // Round to avoid floating-point noise like 48.09999999 in the UI
  const recipeTotals = {
    calories: Math.round(rawTotals.calories),
    protein_g: Math.round(rawTotals.protein_g * 10) / 10,
    carbs_g: Math.round(rawTotals.carbs_g * 10) / 10,
    fat_g: Math.round(rawTotals.fat_g * 10) / 10,
    fiber_g: Math.round(rawTotals.fiber_g * 10) / 10,
  }

  const servings = Math.max(Number(totalServings) || 1, 0.1)
  const eaten = Math.max(Number(servingsEaten) || 1, 0.1)
  const ratio = eaten / servings

  // Macros per serving eaten
  const loggedMacros = {
    calories: Math.round(recipeTotals.calories * ratio),
    protein_g: Math.round(recipeTotals.protein_g * ratio * 10) / 10,
    carbs_g: Math.round(recipeTotals.carbs_g * ratio * 10) / 10,
    fat_g: Math.round(recipeTotals.fat_g * ratio * 10) / 10,
    fiber_g: Math.round(recipeTotals.fiber_g * ratio * 10) / 10,
  }

  // Per-single-serving for display
  const perServing = {
    calories: Math.round(recipeTotals.calories / servings),
    protein_g: Math.round(recipeTotals.protein_g / servings * 10) / 10,
    carbs_g: Math.round(recipeTotals.carbs_g / servings * 10) / 10,
    fat_g: Math.round(recipeTotals.fat_g / servings * 10) / 10,
    fiber_g: Math.round(recipeTotals.fiber_g / servings * 10) / 10,
  }

  async function handleSave() {
    if (!user?.primaryEmailAddress?.emailAddress || !recipeName || ingredients.length === 0) return
    setSaving(true)
    try {
      const name = servingsEaten === '1'
        ? `${recipeName} (1 serving)`
        : `${recipeName} (${servingsEaten} servings)`

      const email = user.primaryEmailAddress.emailAddress

      // Save recipe for future search (and keep the ingredient list so it can be edited later)
      const saveRes = await fetch('/api/recipes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          original_name: editName || undefined,
          recipe: {
            name: recipeName,
            calories: perServing.calories,
            protein_g: perServing.protein_g,
            carbs_g: perServing.carbs_g,
            fat_g: perServing.fat_g,
            fiber_g: perServing.fiber_g,
            servings: Number(totalServings),
            saved_at: new Date().toISOString(),
            ingredients: ingredients.map(packIngredient),
          },
        }),
      })

      if (editName) {
        // Editing: just save the changes, don't add anything to the food log
        if (saveRes.ok) { router.push('/recipes'); router.refresh() }
        else alert('Failed to save changes. Please try again.')
        return
      }

      const res = await fetch('/api/log', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          food_name: name,
          calories: loggedMacros.calories,
          protein_g: loggedMacros.protein_g,
          carbs_g: loggedMacros.carbs_g,
          fat_g: loggedMacros.fat_g,
          fiber_g: loggedMacros.fiber_g,
          meal_slot: mealSlot,
          notes: `Recipe: ${ingredients.length} ingredients, ${totalServings} servings total`,
          date: localDateString(),
        }),
      })
      if (res.ok) { router.push('/log'); router.refresh() }
      else alert('Failed to save. Please try again.')
    } catch {
      alert('Something went wrong.')
    } finally {
      setSaving(false)
    }
  }

  const canSave = !!recipeName && ingredients.length > 0

  return (
    <PlanGate feature="recipe">
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-lg mx-auto px-4 py-6">

        {/* Header */}
        <div className="flex items-center justify-between mb-6">
          <button onClick={() => { router.push(editName ? '/recipes' : '/log'); router.refresh() }} className="text-sm text-gray-500 hover:text-gray-700">← Back</button>
          <h1 className="text-lg font-bold text-gray-800">{editName ? '✏️ Edit Recipe' : '🍳 Recipe Builder'}</h1>
          <div className="w-12" />
        </div>

        {editLoading && <div className="text-center text-sm text-gray-500 mb-4">Loading recipe...</div>}
        {editError && <div className="mb-4 bg-red-50 border border-red-200 rounded-xl px-4 py-3 text-sm text-red-700 text-center">{editError}</div>}
        {editName && ingredients.length === 0 && !editLoading && (
          <div className="mb-4 bg-orange-50 border border-orange-200 rounded-xl px-4 py-3 text-sm text-orange-700">
            This recipe was saved before ingredient lists were stored. Re-add the ingredients below to update it.
          </div>
        )}

        {/* Recipe Name */}
        <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-4 mb-4">
          <label className="text-sm font-medium text-gray-700 block mb-2">Recipe Name</label>
          <input
            value={recipeName}
            onChange={e => setRecipeName(e.target.value)}
            placeholder="e.g. High Protein Pasta, Breakfast Bowl..."
            className="w-full border border-gray-200 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400 text-gray-800"
          />
        </div>

        {/* Ingredients */}
        <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-4 mb-4">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-gray-700">Ingredients ({ingredients.length})</h2>
            <div className="flex gap-2">
              <button
                onClick={() => { setManualMode(false); setShowBarcode(false); setShowSearch(s => !s) }}
                className="text-xs bg-orange-50 text-orange-600 px-3 py-1.5 rounded-lg font-medium hover:bg-orange-100 transition"
              >
                + Search
              </button>
              <button
                onClick={() => { setShowSearch(false); setManualMode(false); setBarcodeError(null); if (!showBarcode) { startBarcodeScanner() } else { setShowBarcode(false) } }}
                className="text-xs bg-indigo-50 text-indigo-600 px-3 py-1.5 rounded-lg font-medium hover:bg-indigo-100 transition"
              >
                🔍 Barcode
              </button>
              <button
                onClick={() => { setShowSearch(false); setShowBarcode(false); setManualMode(m => !m) }}
                className="text-xs bg-gray-100 text-gray-600 px-3 py-1.5 rounded-lg font-medium hover:bg-gray-200 transition"
              >
                + Manual
              </button>
            </div>
          </div>

          {/* Search panel */}
          {showSearch && (
            <div className="mb-4 p-3 bg-orange-50 rounded-xl border border-orange-100">
              <div className="flex gap-2 mb-2">
                <input
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && (e.preventDefault(), handleSearch())}
                  placeholder="Search ingredient..."
                  className="flex-1 border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400 text-gray-800"
                />
                <button
                  onClick={handleSearch}
                  disabled={searching}
                  className="bg-orange-500 text-white px-3 py-2 rounded-lg text-sm font-medium disabled:bg-gray-300"
                >
                  {searching ? '...' : 'Search'}
                </button>
              </div>
              {searchResults.length > 0 && (
                <div className="space-y-1 max-h-48 overflow-y-auto">
                  {searchResults.map((r, i) => (
                    <button key={i} onClick={() => addIngredient(r)}
                      className="w-full text-left px-3 py-2 rounded-lg bg-white hover:bg-orange-50 border border-gray-100 transition-colors">
                      <div className="text-sm font-medium text-gray-800 truncate">{r.name}</div>
                      <div className="text-xs text-gray-500">{r.calories} cal · {r.protein_g}g P · per serving ({r.serving})</div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Barcode scanner panel — video always mounted so ref is valid on first click */}
          <div className={`mb-4 rounded-xl overflow-hidden border border-indigo-100 bg-indigo-50 ${showBarcode ? '' : 'hidden'}`}>
            <div className="relative bg-black" style={{ height: 200 }}>
              <video ref={barcodeVideoRef} className="w-full h-full object-cover" playsInline muted />
              {barcodeLoading && (
                <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/60">
                  <p className="text-white text-sm animate-pulse">Looking up product...</p>
                </div>
              )}
              {!barcodeLoading && (
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                  <div className="w-52 h-20 border-2 border-indigo-400 rounded-lg opacity-70" />
                </div>
              )}
            </div>
            <div className="p-3">
              {barcodeError
                ? <p className="text-xs text-red-600 text-center">{barcodeError}</p>
                : <p className="text-xs text-indigo-600 text-center">Point camera at a barcode to add ingredient</p>
              }
            </div>
          </div>

          {/* Manual ingredient panel */}
          {manualMode && (
            <div className="mb-4 p-3 bg-gray-50 rounded-xl border border-gray-200 space-y-2">
              <p className="text-xs font-medium text-gray-500 mb-2">Enter macros for your serving size (e.g. 1 cup, 150g, 1 egg)</p>
              <input value={manualIngredient.name} onChange={e => setManualIngredient(p => ({ ...p, name: e.target.value }))}
                placeholder="Ingredient name *" className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400 text-gray-800" />
              <div className="grid grid-cols-2 gap-2">
                {[['calories','Calories'],['protein_g','Protein (g)'],['carbs_g','Carbs (g)'],['fat_g','Fat (g)'],['fiber_g','Fiber (g)']].map(([k,l]) => (
                  <div key={k}>
                    <label className="text-xs text-gray-500 block mb-0.5">{l}</label>
                    <input type="number" min="0" value={manualIngredient[k as keyof typeof manualIngredient]}
                      onChange={e => setManualIngredient(p => ({ ...p, [k]: e.target.value }))}
                      className="w-full border border-gray-200 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400 text-gray-800" />
                  </div>
                ))}
              </div>
              <button onClick={addManualIngredient} disabled={!manualIngredient.name}
                className="w-full bg-orange-500 text-white py-2 rounded-lg text-sm font-medium hover:bg-orange-600 disabled:bg-gray-300 transition">
                Add Ingredient
              </button>
            </div>
          )}

          {/* Ingredient list */}
          {ingredients.length === 0 ? (
            <p className="text-center text-gray-500 text-sm py-6">No ingredients yet — search or add manually above</p>
          ) : (
            <div className="space-y-3">
              {ingredients.map(ing => {
                const m = calcIngredientMacros(ing.food, ing.qty, ing.unit)
                return (
                  <div key={ing.id} className="border border-gray-100 rounded-xl p-3">
                    <div className="flex items-start justify-between mb-2">
                      <div className="min-w-0 pr-2">
                        <p className="text-sm font-medium text-gray-800 truncate">{ing.food.name}</p>
                        <p className="text-xs text-gray-500">1 serving = {ing.food.serving}</p>
                      </div>
                      <button onClick={() => removeIngredient(ing.id)} className="text-gray-500 hover:text-red-400 text-lg leading-none shrink-0">×</button>
                    </div>
                    <div className="flex gap-2 mb-2">
                      <input
                        type="number" inputMode="decimal" min="0.1" step="0.1"
                        defaultValue={ing.qty}
                        onChange={e => updateIngredient(ing.id, 'qty', parseFloat(e.target.value) || 0)}
                        className="w-24 border border-gray-200 rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400 text-gray-800"
                      />
                      {ing.isManual ? (
                        // Manual ingredients only know their per-serving macros — lock to 'serving'
                        <div className="flex-1 border border-gray-200 rounded-lg px-2 py-1.5 text-sm bg-gray-50 text-gray-500 flex items-center">
                          serving
                        </div>
                      ) : (
                        <select value={ing.unit} onChange={e => updateIngredient(ing.id, 'unit', e.target.value)}
                          className="flex-1 border border-gray-200 rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400 text-gray-800">
                          {UNITS.map(u => <option key={u} value={u}>{u}</option>)}
                        </select>
                      )}
                    </div>
                    <div className="flex gap-3 text-xs text-gray-500">
                      <span className="font-semibold text-gray-700">{m.calories} cal</span>
                      <span>{m.protein_g}g P</span>
                      <span>{m.carbs_g}g C</span>
                      <span>{m.fat_g}g F</span>
                      <span>{m.fiber_g}g Fi</span>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* Servings */}
        {ingredients.length > 0 && (
          <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-4 mb-4">
            <h2 className="text-sm font-semibold text-gray-700 mb-3">Servings</h2>
            <div className="grid grid-cols-2 gap-4 mb-4">
              <div>
                <label className="text-xs text-gray-500 block mb-1">Total servings this recipe makes</label>
                <input type="number" min="0.5" step="0.5" value={totalServings}
                  onChange={e => setTotalServings(e.target.value)}
                  className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400 text-gray-800" />
              </div>
              <div>
                <label className="text-xs text-gray-500 block mb-1">Servings you&apos;re eating now</label>
                <input type="number" min="0.5" step="0.5" value={servingsEaten}
                  onChange={e => setServingsEaten(e.target.value)}
                  className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400 text-gray-800" />
              </div>
            </div>

            {/* Full recipe totals */}
            <div className="bg-gray-50 rounded-xl p-3 mb-3">
              <p className="text-xs font-semibold text-gray-500 mb-2 uppercase tracking-wide">Whole Recipe</p>
              <div className="grid grid-cols-5 gap-2 text-center">
                <div><div className="font-bold text-gray-800 text-sm">{recipeTotals.calories}</div><div className="text-xs text-gray-500">cal</div></div>
                <div><div className="font-bold text-green-600 text-sm">{recipeTotals.protein_g}g</div><div className="text-xs text-gray-500">protein</div></div>
                <div><div className="font-bold text-blue-600 text-sm">{recipeTotals.carbs_g}g</div><div className="text-xs text-gray-500">carbs</div></div>
                <div><div className="font-bold text-orange-500 text-sm">{recipeTotals.fat_g}g</div><div className="text-xs text-gray-500">fat</div></div>
                <div><div className="font-bold text-emerald-600 text-sm">{recipeTotals.fiber_g}g</div><div className="text-xs text-gray-500">fiber</div></div>
              </div>
            </div>

            {/* Per serving */}
            <div className="bg-gray-50 rounded-xl p-3 mb-3">
              <p className="text-xs font-semibold text-gray-500 mb-2 uppercase tracking-wide">Per Serving (÷{totalServings})</p>
              <div className="grid grid-cols-5 gap-2 text-center">
                <div><div className="font-bold text-gray-800 text-sm">{perServing.calories}</div><div className="text-xs text-gray-500">cal</div></div>
                <div><div className="font-bold text-green-600 text-sm">{perServing.protein_g}g</div><div className="text-xs text-gray-500">protein</div></div>
                <div><div className="font-bold text-blue-600 text-sm">{perServing.carbs_g}g</div><div className="text-xs text-gray-500">carbs</div></div>
                <div><div className="font-bold text-orange-500 text-sm">{perServing.fat_g}g</div><div className="text-xs text-gray-500">fat</div></div>
                <div><div className="font-bold text-emerald-600 text-sm">{perServing.fiber_g}g</div><div className="text-xs text-gray-500">fiber</div></div>
              </div>
            </div>

            {/* What you're logging */}
            <div className="bg-orange-50 border border-orange-200 rounded-xl p-3">
              <p className="text-xs font-semibold text-orange-600 mb-2 uppercase tracking-wide">You&apos;re Logging ({servingsEaten} serving{Number(servingsEaten) !== 1 ? 's' : ''})</p>
              <div className="grid grid-cols-5 gap-2 text-center">
                <div><div className="font-bold text-gray-900 text-sm">{loggedMacros.calories}</div><div className="text-xs text-gray-500">cal</div></div>
                <div><div className="font-bold text-green-700 text-sm">{loggedMacros.protein_g}g</div><div className="text-xs text-gray-500">protein</div></div>
                <div><div className="font-bold text-blue-700 text-sm">{loggedMacros.carbs_g}g</div><div className="text-xs text-gray-500">carbs</div></div>
                <div><div className="font-bold text-orange-600 text-sm">{loggedMacros.fat_g}g</div><div className="text-xs text-gray-500">fat</div></div>
                <div><div className="font-bold text-emerald-700 text-sm">{loggedMacros.fiber_g}g</div><div className="text-xs text-gray-500">fiber</div></div>
              </div>
            </div>
          </div>
        )}

        {/* Meal slot */}
        {!editName && (
        <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-4 mb-6">
          <label className="text-sm font-medium text-gray-700 block mb-2">Meal</label>
          <select value={mealSlot} onChange={e => setMealSlot(e.target.value)}
            className="w-full border border-gray-200 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400 text-gray-800">
            {MEAL_SLOTS.map(s => <option key={s} value={s}>{s.charAt(0).toUpperCase() + s.slice(1)}</option>)}
          </select>
        </div>
        )}

        <button onClick={handleSave} disabled={saving || !canSave}
          className="w-full bg-orange-500 hover:bg-orange-600 disabled:bg-gray-300 text-white font-semibold py-3.5 rounded-xl transition-colors text-sm">
          {saving ? 'Saving...' : editName ? 'Save Changes' : `Save to Log${loggedMacros.calories > 0 ? ` · ${loggedMacros.calories} cal` : ''}`}
        </button>
      </div>
    </div>
    </PlanGate>
  )
}
